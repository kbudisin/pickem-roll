import { Component, Input } from '@angular/core';

// Primary + secondary colors for all 30 NBA teams — static since 2004
const TEAM_COLORS: Record<string, [string, string]> = {
  ATL:  ['#E03A3E', '#C1D32F'],
  BOS:  ['#007A33', '#BA9653'],
  BKN:  ['#000000', '#FFFFFF'],
  CHA:  ['#1D1160', '#00788C'],
  CHI:  ['#CE1141', '#000000'],
  CLE:  ['#860038', '#FDBB30'],
  DAL:  ['#00538C', '#002B5E'],
  DEN:  ['#0E2240', '#FEC524'],
  DET:  ['#C8102E', '#1D42BA'],
  GS:   ['#1D428A', '#FFC72C'],
  HOU:  ['#CE1141', '#000000'],
  IND:  ['#002D62', '#FDBB30'],
  LAC:  ['#C8102E', '#1D428A'],
  LAL:  ['#552583', '#FDB927'],
  MEM:  ['#5D76A9', '#12173F'],
  MIA:  ['#98002E', '#F9A01B'],
  MIL:  ['#00471B', '#EEE1C6'],
  MIN:  ['#0C2340', '#236192'],
  NO:   ['#0C2340', '#C8102E'],
  NY:   ['#006BB6', '#F58426'],
  OKC:  ['#007AC1', '#EF3B24'],
  ORL:  ['#0077C0', '#C4CED4'],
  PHI:  ['#006BB6', '#ED174C'],
  PHX:  ['#1D1160', '#E56020'],
  POR:  ['#E03A3E', '#000000'],
  SAC:  ['#5A2D81', '#63727A'],
  SA:   ['#C4CED4', '#000000'],
  TOR:  ['#CE1141', '#000000'],
  UTAH: ['#002B5C', '#00471B'],
  WSH:  ['#002B5C', '#E31837'],
};

@Component({
  selector: 'app-jersey-icon',
  standalone: true,
  template: `
    <svg viewBox="0 0 100 115" xmlns="http://www.w3.org/2000/svg"
         style="display:block;width:100%;height:100%"
         [attr.aria-label]="num ? teamAbbr + ' #' + num : teamAbbr">
      <!-- Jersey silhouette: two shoulder straps + body -->
      <path
        d="M15,0 C3,12 3,32 8,42 L8,112 L92,112 L92,42 C97,32 97,12 85,0 L77,4 Q50,22 23,4 Z"
        [attr.fill]="primary"
      />
      <!-- Collar V-trim in secondary color -->
      <path
        d="M23,4 Q50,22 77,4"
        fill="none"
        [attr.stroke]="secondary"
        stroke-width="3.5"
        stroke-linecap="round"
      />
      @if (num) {
        <text
          x="50" y="80"
          text-anchor="middle"
          dominant-baseline="middle"
          fill="white"
          [attr.font-size]="num.length > 2 ? 24 : 30"
          font-weight="900"
          font-family="'Arial Black', Arial, sans-serif"
          [attr.stroke]="primary"
          stroke-width="2"
          paint-order="stroke fill"
        >{{ num }}</text>
      }
    </svg>
  `,
  styles: [':host { display: inline-flex; align-items: center; justify-content: center; }'],
})
export class JerseyIconComponent {
  @Input() teamAbbr = '';
  @Input() number: string | number = '';

  get primary()  { return TEAM_COLORS[this.teamAbbr]?.[0] ?? '#334155'; }
  get secondary(){ return TEAM_COLORS[this.teamAbbr]?.[1] ?? '#94a3b8'; }
  get num()      { return String(this.number || ''); }
}
