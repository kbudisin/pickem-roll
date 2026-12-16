import { Component, OnInit, OnDestroy, signal, inject, HostListener } from '@angular/core';
import { CommonModule, NgClass } from '@angular/common';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { NavbarComponent } from '../../shared/components/navbar/navbar.component';
import { BoxscoreModalComponent, BoxscoreGame } from '../../shared/components/boxscore-modal/boxscore-modal.component';
import { AuthService } from '../../core/services/auth.service';
import { FantasyTeamService } from '../../core/services/fantasy-team.service';
import { ApiService } from '../../core/services/api.service';
import { FantasyTeam } from '../../shared/models';
import { RealtimeChannel } from '@supabase/supabase-js';
import { calc3pmBonus, calcMultiBonus } from '../../shared/utils/scoring.util';
import { LastNightResponse, TodayResponse, LeagueJoinResponse, LeagueCreateResponse } from '../../shared/models/api-responses';
import { TZ_ET } from '../../shared/constants/app';
import { getInitials, playerHeadshotUrl } from '../../shared/utils/player.util';

interface GameResult {
  id: string;
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  homeLogo: string;
  awayLogo: string;
  status: string;
  completed: boolean;
  live: boolean;
  time: string;
}

interface TodayGame {
  id: string;
  homeTeam: string;
  awayTeam: string;
  homeLogo: string;
  awayLogo: string;
  status: string;
  completed: boolean;
  live: boolean;
  time: string;
  homeScore: number;
  awayScore: number;
}

interface InjuryItem {
  player: string;
  team: string;
  status: string;
  detail: string;
}

interface TopPlayer {
  playerId?: string;
  name: string;
  team: string;
  teamLogo?: string;
  teamWon?: boolean;
  position: string;
  points: number;
  stats: {
    pts: number; reb: number; oreb?: number | null; dreb?: number | null;
    ast: number; stl?: number; blk?: number; to?: number;
    fg3m?: number; fgm?: number; fga?: number;
    ftm?: number; fta?: number;
  };
}

interface ScoringLine {
  label: string;
  stat: string;
  multiplier: string;
  earned: number;
  isNegative?: boolean;
  isBonus?: boolean;
}

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule, NgClass, RouterLink, FormsModule, NavbarComponent, BoxscoreModalComponent],
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.scss',
})
export class DashboardComponent implements OnInit, OnDestroy {
  private auth        = inject(AuthService);
  private teamService = inject(FantasyTeamService);
  private api         = inject(ApiService);

  get username(): string {
    const u = this.auth.currentUser();
    return this.auth.profileUsername()
      || u?.user_metadata?.['full_name']
      || u?.email?.split('@')[0]
      || 'Player';
  }

  get myTeam(): FantasyTeam | null { return this.teamService.myTeam(); }

  // Username modal
  showUsernameModal = signal(false);
  newUsername       = '';
  usernameError     = signal('');
  usernameLoading   = signal(false);

  topPlayer        = signal<TopPlayer | null>(null);
  topPlayerImgErr  = signal(false);
  lastNightGames   = signal<GameResult[]>([]);
  gamesLoading     = signal(true);
  gamesDate        = signal('');

  todayGames       = signal<TodayGame[]>([]);
  injuries         = signal<InjuryItem[]>([]);
  todayDate        = signal('');
  todayLoading     = signal(true);

  // Scoring breakdown modal
  showScoringModal = signal(false);

  boxscoreGame = signal<BoxscoreGame | null>(null);

  private realtimeChannel: RealtimeChannel | null = null;

  showJoinModal   = signal(false);
  showCreateModal = signal(false);

  myLeagues       = signal<{ id: string; name: string; invite_code: string; is_global?: boolean; member_count?: number }[]>([]);
  myLeaguesLoad   = signal(false);
  myLeagueRanks   = signal<Map<string, number>>(new Map());

  joinCode        = '';
  joinLoading     = signal(false);
  joinError       = signal('');
  joinSuccess     = signal<{ name: string; invite_code: string } | null>(null);

  createName      = '';
  createMaxTeams  = '';
  createPrivate   = false;
  createLoading   = signal(false);
  createError     = signal('');
  createSuccess   = signal<{ name: string; invite_code: string } | null>(null);

  copiedLeagueCode = signal<string | null>(null);


  async ngOnInit() {
    const u = this.auth.currentUser();
    if (!u) return;

    await this.auth.getProfile();

    const emailPrefix    = u.email?.split('@')[0] ?? '';
    const isEmailUser    = (u.app_metadata?.['provider'] ?? 'email') === 'email';
    const storedUsername = this.auth.profileUsername();
    const isAutoUsername = !storedUsername || storedUsername === emailPrefix;

    if (isEmailUser && isAutoUsername) {
      this.newUsername = '';
      this.showUsernameModal.set(true);
    }

    this.teamService.loadMyTeam().subscribe();
    this.loadLastNight();
    this.loadToday();
    this.loadMyLeagues();
    this.subscribeToRealtime();
  }

  private loadLastNight(): void {
    this.api.get<LastNightResponse>('/dashboard/last-night').subscribe({
      next: (data) => {
        this.lastNightGames.set(data.games ?? []);
        this.gamesDate.set(data.date ?? '');
        if (data.topPlayer) {
          this.topPlayer.set(data.topPlayer);
          this.topPlayerImgErr.set(false);
        }
        this.gamesLoading.set(false);
      },
      error: () => this.gamesLoading.set(false),
    });
  }

  private loadToday(): void {
    this.api.get<TodayResponse>('/dashboard/today').subscribe({
      next: (data) => {
        this.todayGames.set(data.games ?? []);
        this.injuries.set(data.injuries ?? []);
        this.todayDate.set(data.date ?? '');
        this.todayLoading.set(false);
      },
      error: () => this.todayLoading.set(false),
    });
  }

  private loadMyLeagues(): void {
    this.myLeaguesLoad.set(true);
    this.api.get<any[]>('/leagues/my/leagues').subscribe({
      next: (data) => {
        const all = data ?? [];
        this.myLeagues.set(all);
        this.myLeaguesLoad.set(false);
        this.loadLeagueRanks(all);
      },
      error: () => this.myLeaguesLoad.set(false),
    });
  }

  private loadLeagueRanks(leagues: any[]): void {
    const uid = this.auth.currentUser()?.id ?? '';
    if (!uid) return;
    leagues.forEach(league => {
      this.api.get<any[]>(`/standings/${league.id}`).subscribe({
        next: (rows) => {
          const myRow = (rows ?? []).find((r: any) => r.user_id === uid);
          if (myRow?.rank) {
            this.myLeagueRanks.update(m => {
              const next = new Map(m);
              next.set(league.id, myRow.rank);
              return next;
            });
          }
        },
      });
    });
  }

  openJoinModal(): void {
    this.joinCode = ''; this.joinError.set(''); this.joinSuccess.set(null);
    this.showJoinModal.set(true);
  }

  openCreateModal(): void {
    this.createName = ''; this.createMaxTeams = ''; this.createPrivate = false;
    this.createError.set(''); this.createSuccess.set(null);
    this.showCreateModal.set(true);
  }

  closeJoinModal():   void { this.showJoinModal.set(false); }
  closeCreateModal(): void { this.showCreateModal.set(false); }

  submitJoin(): void {
    const code = this.joinCode.trim().toUpperCase();
    if (!code) { this.joinError.set('Enter a code'); return; }
    this.joinLoading.set(true); this.joinError.set('');
    this.api.post<LeagueJoinResponse>('/leagues/join', { invite_code: code }).subscribe({
      next: (league) => {
        this.joinSuccess.set({ name: league.name, invite_code: league.invite_code });
        this.joinLoading.set(false);
        this.joinCode = '';
        this.loadMyLeagues();
      },
      error: (e) => {
        this.joinError.set(e?.error?.error || 'Failed to join');
        this.joinLoading.set(false);
      },
    });
  }

  submitCreate(): void {
    const name = this.createName.trim();
    if (!name) { this.createError.set('Ime lige je obavezno'); return; }
    this.createLoading.set(true); this.createError.set('');
    const max_teams = this.createMaxTeams ? parseInt(this.createMaxTeams) : null;
    this.api.post<LeagueCreateResponse>('/leagues', { name, max_teams, is_private: this.createPrivate, scoring_type: 'standard' }).subscribe({
      next: (league) => {
        this.createSuccess.set({ name: league.name, invite_code: league.invite_code });
        this.createLoading.set(false);
        this.createName = ''; this.createMaxTeams = ''; this.createPrivate = false;
        this.loadMyLeagues();
      },
      error: (e) => {
        this.createError.set(e?.error?.error || 'Failed to create league');
        this.createLoading.set(false);
      },
    });
  }

  copyLeagueCode(code: string): void {
    navigator.clipboard.writeText(code).then(() => {
      this.copiedLeagueCode.set(code);
      setTimeout(() => this.copiedLeagueCode.set(null), 2000);
    });
  }

  private subscribeToRealtime(): void {
    const supabase  = this.auth.getSupabaseClient();
    const todayStr  = this.getETDateStr();

    this.realtimeChannel = supabase
      .channel('dashboard-live')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'nba_games', filter: `game_date=eq.${todayStr}` },
        (payload) => this.handleGameUpdate(payload.new as any)
      )
      .subscribe();
  }

  private handleGameUpdate(row: any): void {
    if (!row?.id) return;

    const updated: TodayGame = {
      id:        row.id,
      homeTeam:  row.home_abbr      || '',
      awayTeam:  row.away_abbr      || '',
      homeLogo:  row.home_logo      || '',
      awayLogo:  row.away_logo      || '',
      homeScore: row.home_score     || 0,
      awayScore: row.away_score     || 0,
      status:    row.status === 'live'
                   ? (row.clock ? `Q${row.period} ${row.clock}` : `Q${row.period}`)
                   : row.status === 'final' ? 'Final' : (row.game_time || ''),
      completed: row.status === 'final',
      live:      row.status === 'live',
      time:      row.game_time || '',
    };

    this.todayGames.update(games => {
      const idx = games.findIndex(g => g.id === updated.id);
      if (idx === -1) return [...games, updated];
      const copy = [...games];
      copy[idx]  = updated;
      return copy;
    });
  }

  private getETDateStr(): string {
    const etStr = new Date().toLocaleString('en-US', { timeZone: TZ_ET });
    const et    = new Date(etStr);
    const y     = et.getFullYear();
    const m     = String(et.getMonth() + 1).padStart(2, '0');
    const d     = String(et.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  @HostListener('document:keydown.escape')
  onEscapeKey(): void {
    if (this.showJoinModal())   { this.closeJoinModal();   return; }
    if (this.showCreateModal()) { this.closeCreateModal(); return; }
    if (this.showScoringModal()) {
      this.showScoringModal.set(false);
    } else {
      this.closeBoxscore();
    }
  }

  closeBoxscore(): void {
    this.boxscoreGame.set(null);
  }

  openScoringModal(): void {
    if (this.topPlayer()) this.showScoringModal.set(true);
  }

  closeScoringModal(): void {
    this.showScoringModal.set(false);
  }

  getScoringBreakdown(): ScoringLine[] {
    const p = this.topPlayer();
    if (!p) return [];
    const s = p.stats;
    const lines: ScoringLine[] = [];

    if (s.pts)  lines.push({ label: 'Points',    stat: `${s.pts}`, multiplier: '× 1.0',  earned: s.pts * 1.0 });

    if (s.oreb != null && s.dreb != null) {
      if (s.oreb) lines.push({ label: 'Off. Rebound', stat: `${s.oreb}`, multiplier: '× 1.5',  earned: s.oreb * 1.5 });
      if (s.dreb) lines.push({ label: 'Def. Rebound', stat: `${s.dreb}`, multiplier: '× 1.25', earned: s.dreb * 1.25 });
    } else if (s.reb) {
      lines.push({ label: 'Rebounds', stat: `${s.reb}`, multiplier: '× 1.3', earned: s.reb * 1.3 });
    }

    if (s.ast)  lines.push({ label: 'Assists',    stat: `${s.ast}`, multiplier: '× 1.75', earned: s.ast * 1.75 });
    if (s.stl)  lines.push({ label: 'Steals',     stat: `${s.stl}`, multiplier: '× 2.0',  earned: (s.stl || 0) * 2.0 });
    if (s.blk)  lines.push({ label: 'Blocks',     stat: `${s.blk}`, multiplier: '× 2.0',  earned: (s.blk || 0) * 2.0 });
    if (s.to)   lines.push({ label: 'Turnovers',  stat: `${s.to}`,  multiplier: '× −1.5', earned: (s.to || 0) * -1.5, isNegative: true });

    const missedFg = (s.fga || 0) - (s.fgm || 0);
    const missedFt = (s.fta || 0) - (s.ftm || 0);
    if (missedFg > 0) lines.push({ label: 'Missed FG', stat: `${missedFg}`, multiplier: '× −0.75', earned: missedFg * -0.75, isNegative: true });
    if (missedFt > 0) lines.push({ label: 'Missed FT', stat: `${missedFt}`, multiplier: '× −1.0',  earned: missedFt * -1.0,  isNegative: true });

    const fg3m = s.fg3m || 0;
    const fg3mBonus = calc3pmBonus(fg3m);
    if (fg3mBonus) lines.push({ label: '3PM Bonus', stat: `${fg3m} made`, multiplier: '', earned: fg3mBonus, isBonus: true });

    const multiBonus = calcMultiBonus([s.pts, s.reb, s.ast, s.stl || 0, s.blk || 0]);
    if (multiBonus) {
      const label = multiBonus >= 50 ? 'Quadruple-Double' : multiBonus >= 10 ? 'Triple-Double' : 'Double-Double';
      lines.push({ label: `${label} Bonus`, stat: '', multiplier: '', earned: multiBonus, isBonus: true });
    }

    // Win bonus: only if server confirmed the team actually won
    if (p.teamWon) {
      const computedTotal = lines.reduce((sum, l) => sum + l.earned, 0);
      const winBonus      = Math.round(computedTotal * 0.05 * 100) / 100;
      if (winBonus > 0) {
        lines.push({ label: 'Win Bonus', stat: '+5%', multiplier: '', earned: winBonus, isBonus: true });
      }
    }

    return lines;
  }

  openBoxscore(game: GameResult | TodayGame): void {
    this.boxscoreGame.set(game as BoxscoreGame);
  }

  ngOnDestroy(): void {
    if (this.realtimeChannel) {
      this.auth.getSupabaseClient().removeChannel(this.realtimeChannel);
    }
  }

  getStatusClass(status: string): string {
    const s = status.toLowerCase();
    if (s.includes('final'))  return 'status--final';
    if (s.includes('live') || s.includes('progress') || s.includes('quarter') || s.includes('half')) return 'status--live';
    return 'status--upcoming';
  }

  getInjuryClass(status: string): string {
    const s = status.toLowerCase();
    if (s.includes('out'))         return 'badge--danger';
    if (s.includes('question'))    return 'badge--warning';
    if (s.includes('doubtful'))    return 'badge--warning';
    if (s.includes('probable'))    return 'badge--default';
    return 'badge--default';
  }

  async saveUsername() {
    const val = this.newUsername.trim();
    if (!val || val.length < 3) {
      this.usernameError.set('Username mora imati najmanje 3 znaka.');
      return;
    }
    if (!/^[a-zA-Z0-9_]+$/.test(val)) {
      this.usernameError.set('Samo slova, brojevi i donja crta.');
      return;
    }

    this.usernameLoading.set(true);
    this.usernameError.set('');

    const taken = await this.auth.isUsernameTaken(val);
    if (taken) {
      this.usernameError.set('Username is already taken.');
      this.usernameLoading.set(false);
      return;
    }

    const { error } = await this.auth.updateUsername(val);
    if (error) {
      this.usernameError.set('Error saving. Please try again.');
    } else {
      this.showUsernameModal.set(false);
    }
    this.usernameLoading.set(false);
  }

  getInitials    = getInitials;
  getHeadshotUrl = (id?: string) => playerHeadshotUrl(id ?? '');

  onTopPlayerImgError(): void {
    this.topPlayerImgErr.set(true);
  }

  getTagClass(tag: string): string {
    const map: Record<string, string> = {
      Injury: 'badge--danger',
      Trade:  'badge--warning',
      News:   'badge--default',
    };
    return map[tag] ?? 'badge--default';
  }
}
