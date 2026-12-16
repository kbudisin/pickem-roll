import { Component } from '@angular/core';
import { Router } from '@angular/router';
import { CommonModule } from '@angular/common';

interface FeatureCard {
  icon:        string;
  step:        string;
  title:       string;
  description: string;
}

@Component({
  selector:    'app-landing',
  standalone:  true,
  imports:     [CommonModule],
  templateUrl: './landing.component.html',
  styleUrl:    './landing.component.scss',
})
export class LandingComponent {
  constructor(private router: Router) {}

  features: FeatureCard[] = [
    {
      icon:        '🏀',
      step:        '01',
      title:       'Build Your Lineup',
      description: 'Pick 10 NBA players — 5 starters, 1 sixth man, and 4 bench. Choose your formation (2-2-1, 1-3-1 and more), assign a captain who earns 1.5× points, and set your lineup each round.',
    },
    {
      icon:        '📊',
      step:        '02',
      title:       'Score Each Round',
      description: 'PTS ×1.0 · REB ×1.3 · AST ×1.75 · STL & BLK ×2.0. Earn bonuses for double-doubles (+5), triple-doubles (+10), 3-point barrages, and a +5% win bonus when your player\'s team wins.',
    },
    {
      icon:        '🏆',
      step:        '03',
      title:       'Climb the Ranks',
      description: 'Use your transfer window between rounds to swap players, react to injuries, and fine-tune your squad. Compete in public or private leagues and fight your way to the top of the standings.',
    },
  ];

  goToAuth(tab: 'login' | 'register' = 'register') {
    this.router.navigate(['/auth'], { queryParams: { tab } });
  }
}
