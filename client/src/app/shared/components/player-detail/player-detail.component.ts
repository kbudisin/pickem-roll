import { Component, Input, Output, EventEmitter, OnChanges, SimpleChanges, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ApiService } from '../../../core/services/api.service';
import { firstValueFrom } from 'rxjs';
import { getInitials, playerHeadshotUrl } from '../../utils/player.util';

interface GameHistory {
  gameId: string; gameDate: string; round: number | null;
  opponent: string; pts: number; reb: number; ast: number;
  stl: number; blk: number; to: number; fg3m: number;
  minutes: string; fpt: number;
}
interface RoundAvg { round: number; avgFp: number; }
interface NextGame { gameDate: string; gameTime: string; opponent: string; isHome: boolean; }
interface PlayerInfo {
  id: string; firstName: string; lastName: string; fullName: string;
  position: string; jersey: string; price: number;
  team: { id: string; city: string; name: string; abbreviation: string } | null;
  stats: { games: number; pts: number; reb: number; ast: number; stl: number; blk: number; fantasy_ppg: number } | null;
}

@Component({
  selector: 'app-player-detail',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './player-detail.component.html',
  styleUrl: './player-detail.component.scss',
})
export class PlayerDetailComponent implements OnChanges {
  @Input() playerId: string | null = null;
  @Output() closed = new EventEmitter<void>();

  private api = inject(ApiService);

  loading  = signal(true);
  player   = signal<PlayerInfo | null>(null);
  history  = signal<GameHistory[]>([]);
  roundAvgs = signal<RoundAvg[]>([]);
  nextGames = signal<NextGame[]>([]);
  activeTab = signal<'info' | 'game'>('info');

  ngOnChanges(changes: SimpleChanges) {
    if (changes['playerId'] && this.playerId) {
      this.loadDetail(this.playerId);
    }
  }

  private async loadDetail(id: string) {
    this.loading.set(true);
    this.activeTab.set('info');
    try {
      const res = await firstValueFrom(this.api.get<{ player: any; history: any[]; roundAvgs: any[]; nextGames: any[] }>(`/players/${id}/detail`));
      this.player.set(res.player);
      this.history.set(res.history || []);
      this.roundAvgs.set(res.roundAvgs || []);
      this.nextGames.set(res.nextGames || []);
    } catch {
      this.player.set(null);
    } finally {
      this.loading.set(false);
    }
  }

  close() { this.closed.emit(); }

  get imageUrl(): string {
    return playerHeadshotUrl(this.playerId ?? '');
  }

  imgError = false;
  onImgError() { this.imgError = true; }

  getInitials = getInitials;

  formatDate(d: string): string {
    if (!d) return '';
    const [, m, day] = d.split('-');
    return `${parseInt(day)}/${parseInt(m)}`;
  }

  maxRoundFp(): number {
    return Math.max(...this.roundAvgs().map(r => r.avgFp), 1);
  }

  barHeight(fp: number): number {
    return Math.max((fp / this.maxRoundFp()) * 100, 4);
  }

  last5Avg(): number {
    const h = this.history().slice(0, 5);
    if (!h.length) return 0;
    return Math.round(h.reduce((s, g) => s + g.fpt, 0) / h.length * 100) / 100;
  }

  last10Avg(): number {
    const h = this.history().slice(0, 10);
    if (!h.length) return 0;
    return Math.round(h.reduce((s, g) => s + g.fpt, 0) / h.length * 100) / 100;
  }
}
