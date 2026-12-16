import { Injectable, inject, signal } from '@angular/core';
import { ApiService } from './api.service';
import { AuthService } from './auth.service';
import { tap, firstValueFrom } from 'rxjs';
import { FantasyTeam } from '../../shared/models';

@Injectable({ providedIn: 'root' })
export class FantasyTeamService {
  private auth = inject(AuthService);

  hasTeam = signal<boolean | null>(null);
  myTeam  = signal<FantasyTeam | null>(null);

  teamChecked: Promise<void>;
  private resolveTeamChecked!: () => void;

  constructor(private api: ApiService) {
    this.teamChecked = new Promise(resolve => {
      this.resolveTeamChecked = resolve;
    });
    setTimeout(() => this.resolveTeamChecked(), 5000);
  }

  loadMyTeam() {
    return this.api.get<FantasyTeam | null>('/fantasy-teams/mine').pipe(
      tap(team => {
        this.myTeam.set(team);
        this.hasTeam.set(!!team);
        this.resolveTeamChecked();
      })
    );
  }

  async ensureLoaded(): Promise<boolean> {
    if (this.hasTeam() !== null) return this.hasTeam()!;
    // Wait for auth session before making API call — prevents 401 on page refresh
    await this.auth.sessionReady;
    if (!this.auth.isLoggedIn) {
      this.hasTeam.set(false);
      this.resolveTeamChecked();
      return false;
    }
    try {
      await firstValueFrom(this.loadMyTeam());
    } catch {
      this.hasTeam.set(false);
      this.resolveTeamChecked();
    }
    return this.hasTeam() ?? false;
  }

  createTeam(payload: {
    name: string;
    league_id?: string | null;
    formation: string;
    starters: string[];
    bench: string[];
    captainId?: string;
  }) {
    const body = {
      ...payload,
      league_id: payload.league_id || null,  // empty string → null
    };
    return this.api.post<FantasyTeam>('/fantasy-teams', body).pipe(
      tap(team => {
        this.myTeam.set(team);
        this.hasTeam.set(true);
      })
    );
  }

  makeTransfer(payload: {
    team_id: string;
    remove_player_id: string;
    add_player_id: string;
    position_slot: number;
  }) {
    return this.api.put('/fantasy-teams/transfers', payload);
  }
}
