import { Component, signal, computed, inject, OnInit, HostListener } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { DecimalPipe } from '@angular/common';
import { NavbarComponent } from '../../shared/components/navbar/navbar.component';
import { JerseyIconComponent } from '../../shared/components/jersey-icon/jersey-icon.component';
import { PlayersService } from '../../core/services/players.service';
import { DisplayPlayer } from '../teams-players/teams-players.component';
import { playerHeadshotUrl, teamLogoUrl } from '../../shared/utils/player.util';

type SortKey = 'avgPts' | 'pts' | 'reb' | 'ast' | 'stl' | 'blk';

@Component({
  selector:    'app-team-detail',
  standalone:  true,
  imports:     [NavbarComponent, DecimalPipe, JerseyIconComponent],
  templateUrl: './team-detail.component.html',
  styleUrl:    './team-detail.component.scss',
})
export class TeamDetailComponent implements OnInit {
  private route          = inject(ActivatedRoute);
  private router         = inject(Router);
  private playersService = inject(PlayersService);

  abbr      = signal('');
  teamFull  = signal('');
  logoUrl   = signal('');
  loading   = signal(true);
  error     = signal('');
  players   = signal<DisplayPlayer[]>([]);
  sortBy    = signal<SortKey>('avgPts');

  selectedPlayer = signal<DisplayPlayer | null>(null);

  readonly sorted = computed(() => {
    const key = this.sortBy();
    return [...this.players()].sort((a, b) => {
      if (key === 'avgPts') return b.avgPts - a.avgPts;
      return b.stats[key as keyof DisplayPlayer['stats']] - a.stats[key as keyof DisplayPlayer['stats']];
    });
  });

  async ngOnInit() {
    const abbr = this.route.snapshot.paramMap.get('abbr') ?? '';
    this.abbr.set(abbr);
    this.logoUrl.set(teamLogoUrl(abbr));

    try {
      const raw = await this.playersService.loadPlayers({ team: abbr, limit: 600 });
      const mapped: DisplayPlayer[] = raw.map(p => ({
        id:           p.id,
        name:         p.fullName,
        team:         p.team?.abbreviation ?? '—',
        teamFull:     p.team ? `${p.team.city} ${p.team.name}` : '—',
        teamDivision: p.team?.division ?? '',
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
      }));
      this.players.set(mapped);
      if (mapped.length) this.teamFull.set(mapped[0].teamFull);
    } catch {
      this.error.set('Could not load roster.');
    } finally {
      this.loading.set(false);
    }
  }

  sort(key: SortKey) { this.sortBy.set(key); }
  goBack()           { this.router.navigate(['/teams-players'], { queryParams: { tab: 'teams' } }); }
  onImgError(e: Event) { (e.target as HTMLImageElement).style.display = 'none'; }

  getPositionColor(pos: string): string {
    const map: Record<string, string> = {
      PG: '#00B4D8', SG: '#F7941D', SF: '#22C55E',
      PF: '#F59E0B', C:  '#A78BFA',
      G:  '#00B4D8', F:  '#22C55E',
    };
    return map[pos] ?? '#64748B';
  }

  @HostListener('document:keydown.escape')
  onEscape() { this.selectedPlayer.set(null); }
}
