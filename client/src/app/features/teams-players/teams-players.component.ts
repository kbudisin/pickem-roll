import { Component, signal, computed, inject, OnInit, OnDestroy, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { Subject, debounceTime, distinctUntilChanged, takeUntil } from 'rxjs';
import { NavbarComponent } from '../../shared/components/navbar/navbar.component';
import { JerseyIconComponent } from '../../shared/components/jersey-icon/jersey-icon.component';
import { PlayersService, Player } from '../../core/services/players.service';
import { getInitials, playerHeadshotUrl, teamLogoUrl } from '../../shared/utils/player.util';

type SortKey = 'avgPts' | 'pts' | 'reb' | 'ast' | 'stl' | 'blk';
type Tab = 'players' | 'teams';

export interface DisplayPlayer {
  id:           string;
  name:         string;
  team:         string;
  teamFull:     string;
  teamDivision: string;
  position:     string;
  jersey:       string;
  avgPts:       number;
  games:        number;
  imageUrl:     string;
  stats:        { pts: number; reb: number; ast: number; stl: number; blk: number };
}

interface TeamCard {
  abbr:        string;
  full:        string;
  logoUrl:     string;
  playerCount: number;
  division:    string;
}

interface DivisionGroup {
  name:  string;
  teams: TeamCard[];
}

@Component({
  selector:    'app-teams-players',
  standalone:  true,
  imports:     [CommonModule, FormsModule, NavbarComponent, JerseyIconComponent],
  templateUrl: './teams-players.component.html',
  styleUrl:    './teams-players.component.scss',
})
export class TeamsPlayersComponent implements OnInit, OnDestroy {
  private playersService = inject(PlayersService);
  private router         = inject(Router);
  private route          = inject(ActivatedRoute);
  private destroy$       = new Subject<void>();
  private searchSubject$ = new Subject<string>();

  activeTab  = signal<Tab>('players');
  allPlayers = signal<DisplayPlayer[]>([]);
  loading    = signal(true);
  error      = signal('');

  positionFilter = signal<string>('ALL');
  teamFilter     = signal<string>('');
  sortBy         = signal<SortKey>('avgPts');
  currentPage    = signal(0);

  readonly PAGE_SIZE = 25;

  private _searchQuery = '';
  get searchQuery()    { return this._searchQuery; }
  set searchQuery(v: string) {
    this._searchQuery = v;
    this.searchSubject$.next(v);
  }

  selectedPlayer = signal<DisplayPlayer | null>(null);
  teamDetail     = signal<TeamCard | null>(null);

  readonly positions = ['ALL', 'G', 'F', 'C'];

  readonly DIVISION_ORDER = ['Atlantic', 'Central', 'Southeast', 'Northwest', 'Pacific', 'Southwest'];

  private readonly TEAM_DIVISION: Record<string, string> = {
    BOS: 'Atlantic',  BKN: 'Atlantic',  NY:  'Atlantic',  PHI: 'Atlantic',  TOR: 'Atlantic',
    CHI: 'Central',   CLE: 'Central',   DET: 'Central',   IND: 'Central',   MIL: 'Central',
    ATL: 'Southeast', CHA: 'Southeast', MIA: 'Southeast', ORL: 'Southeast', WSH: 'Southeast',
    DEN: 'Northwest', MIN: 'Northwest', OKC: 'Northwest', POR: 'Northwest', UTAH:'Northwest',
    GS:  'Pacific',   LAC: 'Pacific',   LAL: 'Pacific',   PHX: 'Pacific',   SAC: 'Pacific',
    DAL: 'Southwest', HOU: 'Southwest', MEM: 'Southwest', NO:  'Southwest', SA:  'Southwest',
  };

  readonly teams = computed<TeamCard[]>(() => {
    const map = new Map<string, { full: string; count: number; division: string }>();
    for (const p of this.allPlayers()) {
      if (!p.team || p.team === '—') continue;
      const e = map.get(p.team);
      if (e) e.count++;
      else map.set(p.team, { full: p.teamFull, count: 1, division: p.teamDivision });
    }
    return [...map.entries()]
      .map(([abbr, d]) => ({
        abbr,
        full:        d.full,
        logoUrl:     this.getTeamLogoUrl(abbr),
        playerCount: d.count,
        division:    d.division,
      }))
      .sort((a, b) => a.full.localeCompare(b.full));
  });

  readonly teamsByDivision = computed<DivisionGroup[]>(() => {
    const map = new Map<string, TeamCard[]>();
    for (const t of this.teams()) {
      const div = t.division || 'Other';
      if (!map.has(div)) map.set(div, []);
      map.get(div)!.push(t);
    }
    const ordered = this.DIVISION_ORDER.filter(d => map.has(d));
    const rest    = [...map.keys()].filter(d => !this.DIVISION_ORDER.includes(d));
    return [...ordered, ...rest].map(d => ({ name: d, teams: map.get(d)! }));
  });

  readonly sortedPlayers = computed(() => {
    const sort = this.sortBy();
    return [...this.allPlayers()].sort((a, b) => {
      if (sort === 'avgPts') return b.avgPts - a.avgPts;
      return b.stats[sort as keyof DisplayPlayer['stats']] - a.stats[sort as keyof DisplayPlayer['stats']];
    });
  });

  readonly teamFilteredPlayers = computed(() => {
    const team = this.teamFilter();
    return team ? this.sortedPlayers().filter(p => p.team === team) : this.sortedPlayers();
  });

  readonly pagedPlayers = computed(() => {
    const start = this.currentPage() * this.PAGE_SIZE;
    return this.teamFilteredPlayers().slice(start, start + this.PAGE_SIZE);
  });

  readonly totalPages = computed(() =>
    Math.ceil(this.teamFilteredPlayers().length / this.PAGE_SIZE)
  );

  readonly pageNumbers = computed(() => {
    const total = this.totalPages();
    const cur   = this.currentPage();
    if (total <= 7) return Array.from({ length: total }, (_, i) => i);
    const pages = new Set<number>();
    pages.add(0);
    pages.add(total - 1);
    for (let i = Math.max(0, cur - 1); i <= Math.min(total - 1, cur + 1); i++) pages.add(i);
    return [...pages].sort((a, b) => a - b);
  });

  readonly firstOnPage = computed(() => this.currentPage() * this.PAGE_SIZE + 1);
  readonly lastOnPage  = computed(() =>
    Math.min((this.currentPage() + 1) * this.PAGE_SIZE, this.teamFilteredPlayers().length)
  );

  // Players shown in team detail modal
  readonly teamDetailPlayers = computed(() => {
    const t = this.teamDetail();
    if (!t) return [];
    return this.allPlayers()
      .filter(p => p.team === t.abbr)
      .sort((a, b) => b.avgPts - a.avgPts);
  });

  async ngOnInit() {
    const tab = this.route.snapshot.queryParamMap.get('tab');
    if (tab === 'teams') this.activeTab.set('teams');

    this.searchSubject$.pipe(
      debounceTime(350),
      distinctUntilChanged(),
      takeUntil(this.destroy$),
    ).subscribe(() => {
      this.currentPage.set(0);
      this.fetchPlayers();
    });
    await this.fetchPlayers();
  }

  ngOnDestroy() {
    this.destroy$.next();
    this.destroy$.complete();
  }

  async fetchPlayers() {
    this.loading.set(true);
    this.error.set('');
    try {
      const filters: Record<string, any> = { limit: 700 };
      if (this._searchQuery)               filters['search']   = this._searchQuery;
      if (this.positionFilter() !== 'ALL') filters['position'] = this.positionFilter();

      const players = await this.playersService.loadPlayers(filters);
      this.allPlayers.set(players.map(p => this.toDisplay(p)));
    } catch {
      this.error.set('Could not load players. Make sure the server is running.');
    } finally {
      this.loading.set(false);
    }
  }

  private toDisplay(p: Player): DisplayPlayer {
    return {
      id:           p.id,
      name:         p.fullName,
      team:         p.team?.abbreviation ?? '—',
      teamFull:     p.team ? `${p.team.city} ${p.team.name}` : '—',
      teamDivision: p.team?.division || this.TEAM_DIVISION[p.team?.abbreviation ?? ''] || '',
      position:     p.position || '—',
      jersey:       p.jersey || '',
      avgPts:       +(p.stats?.fantasy_ppg ?? 0).toFixed(1),
      games:        p.stats?.games ?? 0,
      imageUrl:     playerHeadshotUrl(p.id),
      stats: {
        pts: +(p.stats?.pts ?? 0).toFixed(1),
        reb: +(p.stats?.reb ?? 0).toFixed(1),
        ast: +(p.stats?.ast ?? 0).toFixed(1),
        stl: +(p.stats?.stl ?? 0).toFixed(1),
        blk: +(p.stats?.blk ?? 0).toFixed(1),
      },
    };
  }

  onImgError(e: Event)     { (e.target as HTMLImageElement).style.display = 'none'; }
  onLogoError(e: Event)    { (e.target as HTMLImageElement).style.display = 'none'; }

  switchTab(tab: Tab) { this.activeTab.set(tab); }

  onPositionChange(pos: string) {
    this.positionFilter.set(pos);
    this.currentPage.set(0);
    this.fetchPlayers();
  }

  onTeamFilterChange(abbr: string) {
    this.teamFilter.set(this.teamFilter() === abbr ? '' : abbr);
    this.currentPage.set(0);
  }

  onSortChange(key: SortKey) {
    this.sortBy.set(key);
    this.currentPage.set(0);
  }

  goToPage(page: number) {
    if (page < 0 || page >= this.totalPages()) return;
    this.currentPage.set(page);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  openTeamDetail(team: TeamCard) {
    this.router.navigate(['/teams-players/team', team.abbr]);
  }
  closeTeamDetail() { this.teamDetail.set(null); }

  getTeamLogoUrl = teamLogoUrl;
  getInitials    = getInitials;

  openDetail(player: DisplayPlayer): void { this.selectedPlayer.set(player); }
  closeDetail(): void                      { this.selectedPlayer.set(null);  }

  getPositionColor(pos: string): string {
    const map: Record<string, string> = {
      PG: '#00B4D8', SG: '#F7941D', SF: '#22C55E',
      PF: '#F59E0B', C:  '#A78BFA',
      G:  '#00B4D8', F:  '#22C55E',
    };
    return map[pos] ?? '#64748B';
  }

  @HostListener('document:keydown.escape')
  onEscape() {
    if (this.teamDetail())     { this.closeTeamDetail(); return; }
    if (this.selectedPlayer()) { this.closeDetail();     return; }
  }
}
