import { Component, OnInit, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { NavbarComponent } from '../../shared/components/navbar/navbar.component';
import { BoxscoreModalComponent, BoxscoreGame } from '../../shared/components/boxscore-modal/boxscore-modal.component';
import { ApiService } from '../../core/services/api.service';

interface Game {
  id:        string;
  homeTeam:  string;
  awayTeam:  string;
  homeLogo:  string;
  awayLogo:  string;
  homeScore: number;
  awayScore: number;
  status:    string;
  completed: boolean;
  live:      boolean;
  time:      string;
}

interface GamesResponse {
  date:     string | null;
  games:    Game[];
  prevDate: string | null;
  nextDate: string | null;
}

@Component({
  selector:    'app-schedule',
  standalone:  true,
  imports:     [CommonModule, NavbarComponent, BoxscoreModalComponent],
  templateUrl: './schedule.component.html',
  styleUrl:    './schedule.component.scss',
})
export class ScheduleComponent implements OnInit {
  private api = inject(ApiService);

  date     = signal<string | null>(null);
  games    = signal<Game[]>([]);
  loading  = signal(true);
  prevDate = signal<string | null>(null);
  nextDate = signal<string | null>(null);

  activeGame = signal<BoxscoreGame | null>(null);

  ngOnInit() {
    this.loadGames();
  }

  loadGames(date?: string) {
    this.loading.set(true);
    this.games.set([]);
    const params: Record<string, string> | undefined = date ? { date } : undefined;
    this.api.get<GamesResponse>('/games', params).subscribe({
      next: (res) => {
        this.date.set(res.date);
        this.games.set(res.games ?? []);
        this.prevDate.set(res.prevDate);
        this.nextDate.set(res.nextDate);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  goToPrev() { if (this.prevDate()) this.loadGames(this.prevDate()!); }
  goToNext() { if (this.nextDate()) this.loadGames(this.nextDate()!); }

  formatDate(d: string | null): string {
    if (!d) return '';
    const [y, m, day] = d.split('-');
    return new Date(+y, +m - 1, +day).toLocaleDateString('hr', {
      day: '2-digit', month: '2-digit', year: 'numeric',
    });
  }

  openBoxscore(game: Game) {
    if (!game.completed && !game.live) return;
    this.activeGame.set(game as BoxscoreGame);
  }

  closeBoxscore() {
    this.activeGame.set(null);
  }

  getStatusClass(game: Game): string {
    if (game.completed) return 'status--final';
    if (game.live)      return 'status--live';
    return 'status--upcoming';
  }
}
