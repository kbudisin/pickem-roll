import { Routes } from '@angular/router';
import { authGuard } from './core/guards/auth.guard';
import { teamGuard } from './core/guards/team.guard';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () =>
      import('./features/landing/landing.component').then(m => m.LandingComponent),
  },
  {
    path: 'auth',
    loadComponent: () =>
      import('./features/auth/auth.component').then(m => m.AuthComponent),
  },
  {
    path: 'auth/reset',
    loadComponent: () =>
      import('./features/auth-reset/auth-reset.component').then(m => m.AuthResetComponent),
  },
  {
    path: 'dashboard',
    loadComponent: () =>
      import('./features/dashboard/dashboard.component').then(m => m.DashboardComponent),
    canActivate: [authGuard],
  },
  {
    path: 'create-team',
    loadComponent: () =>
      import('./features/create-team/create-team.component').then(m => m.CreateTeamComponent),
    canActivate: [authGuard],
  },
  {
    path: 'my-team',
    loadComponent: () =>
      import('./features/my-team/my-team.component').then(m => m.MyTeamComponent),
    canActivate: [authGuard, teamGuard],
  },
  {
    path: 'teams-players',
    loadComponent: () =>
      import('./features/teams-players/teams-players.component').then(m => m.TeamsPlayersComponent),
    canActivate: [authGuard],
  },
  {
    path: 'teams-players/team/:abbr',
    loadComponent: () =>
      import('./features/team-detail/team-detail.component').then(m => m.TeamDetailComponent),
    canActivate: [authGuard],
  },
  {
    path: 'standings',
    loadComponent: () =>
      import('./features/standings/standings.component').then(m => m.StandingsComponent),
    canActivate: [authGuard],
  },
  {
    path: 'schedule',
    loadComponent: () =>
      import('./features/schedule/schedule.component').then(m => m.ScheduleComponent),
    canActivate: [authGuard],
  },
  {
    path: 'leagues',
    loadComponent: () =>
      import('./features/leagues/leagues.component').then(m => m.LeaguesComponent),
    canActivate: [authGuard],
  },
  {
    path: 'rules',
    loadComponent: () =>
      import('./features/rules/rules.component').then(m => m.RulesComponent),
    canActivate: [authGuard],
  },
  {
    path: '**',
    redirectTo: '',
  },
];
