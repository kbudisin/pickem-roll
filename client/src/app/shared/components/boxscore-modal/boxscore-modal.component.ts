import { Component, Input, Output, EventEmitter, signal, inject, OnInit, OnDestroy, OnChanges, SimpleChanges, HostListener } from '@angular/core';
import { CommonModule, DecimalPipe } from '@angular/common';
import { ApiService } from '../../../core/services/api.service';
import { playerHeadshotUrl } from '../../utils/player.util';

export interface BoxscoreGame {
  id:        string;
  homeTeam:  string;
  awayTeam:  string;
  homeLogo:  string;
  awayLogo:  string;
  homeScore: number;
  awayScore: number;
  status:    string;
  live?:     boolean;
}

export interface BoxscorePlayer {
  id:             string;
  name:           string;
  jersey:         string;
  minutes:        string;
  starter:        boolean;
  pts:            number;
  reb:            number;
  ast:            number;
  stl:            number;
  blk:            number;
  to:             number;
  fg3m:           number;
  fgm:            number;
  fga:            number;
  ftm:            number;
  fta:            number;
  fantasy_points: number;
}

interface BoxscoreData {
  homePlayers: BoxscorePlayer[];
  awayPlayers: BoxscorePlayer[];
}

@Component({
  selector:    'app-boxscore-modal',
  standalone:  true,
  imports:     [CommonModule, DecimalPipe],
  templateUrl: './boxscore-modal.component.html',
  styleUrl:    './boxscore-modal.component.scss',
})
export class BoxscoreModalComponent implements OnInit, OnDestroy, OnChanges {
  @Input({ required: true }) game!: BoxscoreGame;
  @Input() autoRefresh = false;
  @Output() closed = new EventEmitter<void>();

  private api = inject(ApiService);

  data       = signal<BoxscoreData | null>(null);
  loading    = signal(false);
  activeTeam = signal<'home' | 'away'>('home');

  private refreshInterval: ReturnType<typeof setInterval> | null = null;

  ngOnInit() {
    this.loadBoxscore();
  }

  ngOnChanges(changes: SimpleChanges) {
    if (changes['game'] && !changes['game'].firstChange) {
      this.clearInterval();
      this.data.set(null);
      this.activeTeam.set('home');
      this.loadBoxscore();
    }
  }

  private loadBoxscore(): void {
    this.loading.set(true);
    this.api.get<BoxscoreData>(`/dashboard/boxscore/${this.game.id}`).subscribe({
      next:  (d) => { this.data.set(d); this.loading.set(false); },
      error: ()  => this.loading.set(false),
    });

    if (this.autoRefresh && this.game.live) {
      this.refreshInterval = setInterval(() => {
        if (!this.game.live) { this.clearInterval(); return; }
        this.api.get<BoxscoreData>(`/dashboard/boxscore/${this.game.id}`).subscribe({
          next: (d) => this.data.set(d),
        });
      }, 30_000);
    }
  }

  private clearInterval(): void {
    if (this.refreshInterval !== null) {
      clearInterval(this.refreshInterval);
      this.refreshInterval = null;
    }
  }

  get players(): BoxscorePlayer[] {
    const d = this.data();
    if (!d) return [];
    return this.activeTeam() === 'home' ? d.homePlayers : d.awayPlayers;
  }

  get hasStarterInfo(): boolean {
    return this.players.some(p => p.starter);
  }

  get starters(): BoxscorePlayer[] {
    return this.players.filter(p => p.starter);
  }

  get bench(): BoxscorePlayer[] {
    return this.hasStarterInfo ? this.players.filter(p => !p.starter) : [];
  }

  headshotUrl = playerHeadshotUrl;

  switchTeam(side: 'home' | 'away'): void {
    this.activeTeam.set(side);
  }

  close(): void {
    this.closed.emit();
  }

  @HostListener('document:keydown.escape')
  onEscape() { this.close(); }

  ngOnDestroy(): void {
    this.clearInterval();
  }
}
