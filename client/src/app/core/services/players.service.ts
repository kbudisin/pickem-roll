import { Injectable, signal, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { ApiService } from './api.service';

export interface PlayerStats {
  games:      number;
  pts:        number;
  reb:        number;
  ast:        number;
  stl:        number;
  blk:        number;
  fg_pct:     number;
  fg3_pct:    number;
  ft_pct:     number;
  min:        number;
  fantasy_ppg: number;
}

export interface NbaTeam {
  id:           string;
  city:         string;
  name:         string;
  abbreviation: string;
  conference:   string;
  division:     string;
}

export interface Player {
  id:        string;
  firstName: string;
  lastName:  string;
  fullName:  string;
  position:  string;
  jersey:    string;
  team:      NbaTeam | null;
  price:     number;
  stats:     PlayerStats | null;
}

export interface PlayersResponse {
  players: Player[];
  total:   number;
}

export interface PlayerFilters {
  search?:   string;
  position?: string;
  team?:     string;
  season?:   string;
  limit?:    number;
  offset?:   number;
}

@Injectable({ providedIn: 'root' })
export class PlayersService {
  private api = inject(ApiService);

  loading = signal(false);
  players = signal<Player[]>([]);
  total   = signal(0);
  error   = signal('');

  /** Fetch players from backend with optional filters */
  async loadPlayers(filters: PlayerFilters = {}): Promise<Player[]> {
    this.loading.set(true);
    this.error.set('');
    try {
      const params: Record<string, string> = {};
      if (filters.search)   params['search']   = filters.search;
      if (filters.position) params['position'] = filters.position;
      if (filters.team)     params['team']      = filters.team;
      if (filters.season)   params['season']    = filters.season;
      if (filters.limit)    params['limit']     = String(filters.limit);
      if (filters.offset)   params['offset']    = String(filters.offset);

      const res = await firstValueFrom(
        this.api.get<PlayersResponse>('/players', params)
      );
      this.players.set(res.players || []);
      this.total.set(res.total || 0);
      return res.players || [];
    } catch (err: any) {
      this.error.set(err?.message || 'Failed to load players');
      return [];
    } finally {
      this.loading.set(false);
    }
  }

}
