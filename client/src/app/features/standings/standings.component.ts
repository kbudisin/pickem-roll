import { Component, signal, inject, OnInit, OnDestroy } from '@angular/core';
import { CommonModule, NgClass } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { NavbarComponent } from '../../shared/components/navbar/navbar.component';
import { AuthService } from '../../core/services/auth.service';
import { ApiService } from '../../core/services/api.service';
import { RealtimeChannel } from '@supabase/supabase-js';

interface League {
  id:           string;
  name:         string;
  invite_code:  string;
}

interface StandingsEntry {
  rank:          number;
  teamId:        string;
  userId:        string;
  teamName:      string;
  manager:       string;
  totalPts:      number;
  roundPts:      number;
  isCurrentUser: boolean;
}

@Component({
  selector: 'app-standings',
  standalone: true,
  imports: [CommonModule, NgClass, NavbarComponent],
  templateUrl: './standings.component.html',
  styleUrl: './standings.component.scss',
})
export class StandingsComponent implements OnInit, OnDestroy {
  private auth = inject(AuthService);
  private api  = inject(ApiService);

  leagues          = signal<League[]>([]);
  selectedLeague   = signal<League | null>(null);
  standings        = signal<StandingsEntry[]>([]);
  loading          = signal(true);
  standingsLoading = signal(false);

  private realtimeChannel: RealtimeChannel | null = null;

  async ngOnInit() {
    await this.loadLeagues();
  }

  private async loadLeagues(): Promise<void> {
    try {
      const data = await firstValueFrom(this.api.get<League[]>('/leagues/my/leagues'));
      this.leagues.set(data ?? []);
      if (data?.length) await this.selectLeague(data[0]);
    } catch {
      // user has no leagues
    } finally {
      this.loading.set(false);
    }
  }

  async selectLeague(league: League): Promise<void> {
    this.selectedLeague.set(league);
    this.unsubscribeRealtime();
    await this.loadStandings(league.id);
    this.subscribeToRealtime(league.id);
  }

  private async loadStandings(leagueId: string): Promise<void> {
    this.standingsLoading.set(true);
    try {
      const data = await firstValueFrom(this.api.get<any[]>(`/standings/${leagueId}`));
      const myUserId = this.auth.currentUser()?.id;
      this.standings.set((data ?? []).map(t => ({
        rank:          t.rank,
        teamId:        t.id,
        userId:        t.user_id,
        teamName:      t.name,
        manager:       t.profiles?.username || '—',
        totalPts:      Math.round((t.total_points || 0) * 100) / 100,
        roundPts:      Math.round((t.round_points || 0) * 100) / 100,
        isCurrentUser: t.user_id === myUserId,
      })));
    } catch {
      this.standings.set([]);
    } finally {
      this.standingsLoading.set(false);
    }
  }

  private subscribeToRealtime(leagueId: string): void {
    const supabase = this.auth.getSupabaseClient();
    this.realtimeChannel = supabase
      .channel(`standings-${leagueId}`)
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'fantasy_teams', filter: `league_id=eq.${leagueId}` },
        (payload) => this.handleTeamUpdate(payload.new as any)
      )
      .subscribe();
  }

  private handleTeamUpdate(row: any): void {
    if (!row?.id) return;
    this.standings.update(list => {
      const updated = list.map(e =>
        e.teamId === row.id
          ? {
              ...e,
              totalPts: Math.round((row.total_points || 0) * 100) / 100,
              roundPts: Math.round((row.round_points || 0) * 100) / 100,
            }
          : e
      );
      return updated
        .slice()
        .sort((a, b) => b.totalPts - a.totalPts)
        .map((e, i) => ({ ...e, rank: i + 1 }));
    });
  }

  private unsubscribeRealtime(): void {
    if (this.realtimeChannel) {
      this.auth.getSupabaseClient().removeChannel(this.realtimeChannel);
      this.realtimeChannel = null;
    }
  }

  ngOnDestroy(): void {
    this.unsubscribeRealtime();
  }

  getRankClass(rank: number): string {
    if (rank === 1) return 'rank--gold';
    if (rank === 2) return 'rank--silver';
    if (rank === 3) return 'rank--bronze';
    return '';
  }
}
