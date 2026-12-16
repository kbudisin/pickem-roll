import { Component, signal, computed, inject, OnInit, OnDestroy, HostListener } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { NavbarComponent } from '../../shared/components/navbar/navbar.component';
import { PlayerDetailComponent } from '../../shared/components/player-detail/player-detail.component';
import { AuthService } from '../../core/services/auth.service';
import { ApiService } from '../../core/services/api.service';
import { PlayersService } from '../../core/services/players.service';
import { RealtimeChannel } from '@supabase/supabase-js';
import { firstValueFrom } from 'rxjs';
import { FORMATIONS, FormationSlotDef, ALL_FORMATION_KEYS } from '../../shared/constants/formations';
import { getSlotMultiplier, buildFpBreakdown, FpBreakdownRow } from '../../shared/utils/scoring.util';
import {
  RosterPlayer, FullTeam, GamedayStats, LastNightStats, GamedayData, StatRow,
  RoundSummary, RoundDetail, CurrentRoundInfo, TransferCandidate,
  HistoryPlayerStats, HistoryStatPopup, PlayerGameInfo,
} from './my-team.types';
import { PlayerRoundStatsResponse } from '../../shared/models/api-responses';
import { SEASON, TZ_LOCAL, BUDGET as TEAM_BUDGET, SIXTH_IDX as SIXTH_MAN_IDX } from '../../shared/constants/app';
import { getInitials, lastName, slotLeft, slotTop, playerHeadshotUrl } from '../../shared/utils/player.util';

@Component({
  selector: 'app-my-team',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, NavbarComponent, PlayerDetailComponent],
  templateUrl: './my-team.component.html',
  styleUrl: './my-team.component.scss',
})
export class MyTeamComponent implements OnInit, OnDestroy {
  private auth           = inject(AuthService);
  private api            = inject(ApiService);
  private playersService = inject(PlayersService);

  private rosterPlayerIds  = new Set<string>();
  private realtimeChannel:  RealtimeChannel | null = null;
  private teamScoreChannel: RealtimeChannel | null = null;

  readonly CAPTAIN_MULTIPLIER = 1.5;
  readonly BUDGET = TEAM_BUDGET;

  readonly SIXTH_IDX = SIXTH_MAN_IDX;
  readonly BENCH_INDICES = [6, 7, 8, 9] as const;
  readonly ALL_FORMATIONS = ALL_FORMATION_KEYS;

  team      = signal<FullTeam | null>(null);
  loading   = signal(true);
  loadError = signal('');

  localSlots        = signal<(RosterPlayer | null)[]>(new Array(10).fill(null));
  selectedFormation = signal('2-2-1');
  captainPlayerId   = signal<string | null>(null);
  isDirty           = signal(false);
  savingLineup      = signal(false);
  saveError         = signal('');

  formationMenuOpen  = signal(false);

  swapSourceIdx      = signal<number | null>(null);
  captainPickMode    = signal(false);
  captainModalOpen   = signal(false);
  pendingCaptainId   = signal<string | null>(null);

  private posGroup(pos: string): string {
    if (!pos) return '';
    const p = pos.toUpperCase();
    if (p === 'PG' || p === 'SG' || p === 'G') return 'G';
    if (p === 'SF' || p === 'PF' || p === 'F') return 'F';
    if (p === 'C') return 'C';
    return p;
  }

  readonly swapTargetIndices = computed((): Set<number> => {
    const src = this.swapSourceIdx();
    if (src === null) return new Set();
    const slots = this.localSlots();
    const srcPlayer = slots[src];
    if (!srcPlayer) return new Set();
    const srcGroup = this.posGroup(srcPlayer.position);
    const srcPlayed = this.hasPlayerPlayed(srcPlayer.player_id);
    const result = new Set<number>();
    slots.forEach((p, i) => {
      if (i === src || !p) return;
      if (this.isPlayerTargetLocked(p.player_id)) return;
      // Source who played (6th/bench) can only swap to bench slots (> 6), not to court
      if (srcPlayed && srcPlayer.position_slot >= 6 && p.position_slot <= 6) return;
      // Free swap only when both slots are bench/6th (≥5); any starter involved requires same position group
      const eitherIsStarter = src < 5 || i < 5;
      if (!eitherIsStarter || this.posGroup(p.position) === srcGroup) result.add(i);
    });
    return result;
  });

  playerPopup = signal<RosterPlayer | null>(null);
  detailPlayerId = signal<string | null>(null);

  readonly isViewingHistory = computed(() =>
    this.viewingRoundNum() !== null && !!this.viewingRoundDetail()
  );

  // When viewing a past round, map historical roster into the slot array.
  // avgFp is repurposed to hold the round FP for display.
  readonly displaySlots = computed((): (RosterPlayer | null)[] => {
    const detail = this.viewingRoundDetail();
    if (this.viewingRoundNum() !== null && detail) {
      const arr: (RosterPlayer | null)[] = new Array(10).fill(null);
      for (const entry of detail.roster) {
        const idx = entry.position_slot - 1;
        if (idx >= 0 && idx < 10) {
          arr[idx] = {
            player_id:     entry.player_id,
            position_slot: entry.position_slot,
            is_starter:    entry.position_slot <= 5,
            name:          entry.name,
            position:      entry.position,
            team:          entry.team,
            jersey:        '',
            imageUrl:      entry.imageUrl,
            imgError:      entry.imgError,
            stats:         { games: 0, pts: 0, reb: 0, ast: 0, stl: 0, blk: 0, fg_pct: 0 },
            avgFp:         entry.fp,
          } as RosterPlayer;
        }
      }
      return arr;
    }
    return this.localSlots();
  });

  priceMap = signal<Map<string, number>>(new Map());

  readonly usedBudget = computed(() => {
    const map = this.priceMap();
    if (map.size === 0) return 0;
    return this.localSlots()
      .filter((p): p is RosterPlayer => p !== null)
      .reduce((sum, p) => sum + (map.get(p.player_id) ?? 0), 0);
  });

  readonly remainingBudget = computed(() =>
    Math.round((this.BUDGET - this.usedBudget()) * 10) / 10
  );

  rightTab       = signal<'team' | 'players' | 'rules'>('team');
  rightSearch    = '';
  rightFilter    = signal<string>('ALL');
  rightTeam      = signal<string>('ALL');
  rightMinPrice    = signal<number>(0);
  rightMaxPrice    = signal<number>(30);
  rightAffordable  = signal<boolean>(false);
  rightSort        = signal<'fp' | 'price_asc' | 'price_desc' | 'name'>('fp');

  readonly SORT_OPTIONS = [
    { label: 'Avg FP ↓',  value: 'fp'        },
    { label: 'Price ↓',   value: 'price_desc' },
    { label: 'Price ↑',   value: 'price_asc'  },
    { label: 'Name A–Z',  value: 'name'       },
  ];

  gameday = signal<GamedayData | null>(null);

  rounds             = signal<RoundSummary[]>([]);
  currentRoundInfo   = signal<CurrentRoundInfo | null>(null);
  viewingRoundNum    = signal<number | null>(null); // null = current round
  viewingRoundDetail = signal<RoundDetail | null>(null);
  roundDetailLoading = signal(false);
  roundDropdownOpen  = signal(false);
  historyStatPopup   = signal<HistoryStatPopup | null>(null);

  transferTarget     = signal<RosterPlayer | null>(null);
  pendingTransfer    = signal<{ out: RosterPlayer; in: TransferCandidate } | null>(null);
  transferCandidates = signal<TransferCandidate[]>([]);
  transferLoading    = signal(false);

  minPlayerPrice = computed(() => {
    const prices = this.transferCandidates().map(p => p.price);
    return prices.length ? Math.min(...prices) : 0;
  });
  showSuccess        = signal(false);
  transferError      = signal('');
  savingTransfer     = signal(false);

  readonly positions = ['ALL', 'G', 'F', 'C'];

  readonly starterSlotDefs = computed((): FormationSlotDef[] =>
    FORMATIONS[this.selectedFormation()] ?? FORMATIONS['2-2-1']
  );

  readonly captainPlayer = computed(() => {
    const id = this.captainPlayerId();
    if (!id) return null;
    return this.localSlots().find(p => p?.player_id === id) ?? null;
  });

  // round_points updated live via Realtime on fantasy_teams table (server is source of truth)
  readonly currentRoundFp = computed(() => {
    if (this.gameday()?.transferWindowOpen) return 0;
    return this.team()?.round_points ?? 0;
  });

  readonly displayTotalFp = computed(() => {
    const total = this.team()?.total_points ?? 0;
    const round = this.team()?.round_points ?? 0;
    return total + round;
  });

  readonly currentRoundNumber = computed(() =>
    this.currentRoundInfo()?.round_number ?? (this.rounds().length + 1)
  );

  readonly currentTurnNumber = computed(() => {
    const cri = this.currentRoundInfo();
    if (!cri) return 1;
    const today = cri.turns.find(t => t.is_today);
    return today?.turn_number ?? (cri.turns.filter(t => t.is_past).length + 1);
  });

  readonly totalTurns = computed(() => this.currentRoundInfo()?.turns?.length ?? 0);

  playerTurnLabels(teamId: string | null): { turn: number; label: string; isToday: boolean; isPast: boolean }[] {
    const cri = this.currentRoundInfo();
    if (!cri || !teamId) return [];
    const results: { turn: number; label: string; isToday: boolean; isPast: boolean }[] = [];
    for (const t of cri.turns) {
      const m = t.matchups.find(g => g.home_team_id === teamId || g.away_team_id === teamId);
      if (m) {
        const isHome = m.home_team_id === teamId;
        const oppAbbr = isHome ? m.away_abbr : m.home_abbr;
        const prefix = isHome ? 'VS' : '@';
        results.push({ turn: t.turn_number, label: `T${t.turn_number} ${prefix} ${oppAbbr}`, isToday: t.is_today, isPast: t.is_past });
      }
    }
    return results;
  }

  get isTransferMode(): boolean {
    return !!this.transferTarget() && (this.gameday()?.transferWindowOpen ?? false);
  }

  get transferBudgetAvailable(): number {
    const target    = this.transferTarget();
    const freed     = target ? (this.priceMap().get(target.player_id) ?? 0) : 0;
    return Math.round((this.remainingBudget() + freed) * 10) / 10;
  }

  async ngOnInit() {
    await Promise.all([this.loadTeam(), this.loadGamedayStats()]);
    this.subscribeToRealtime();
    this.loadTransferCandidates();
    this.loadRounds();
  }

  private async loadTeam() {
    this.loading.set(true);
    this.loadError.set('');
    this.isDirty.set(false);
    try {
      const data = await firstValueFrom(this.api.get<FullTeam | null>('/fantasy-teams/mine/full'));
      if (data) {
        data.roster = data.roster.map(p => ({ ...p, imgError: false }));
        const slots: (RosterPlayer | null)[] = new Array(10).fill(null);
        data.roster.forEach(p => { slots[p.position_slot - 1] = p; });
        this.localSlots.set(slots);
        this.selectedFormation.set(data.formation || '2-2-1');
        this.captainPlayerId.set(data.captain_player_id || null);
        this.team.set(data);
        this.rosterPlayerIds = new Set(data.roster.map(p => p.player_id));
        // Preload all player images so swap doesn't flash
        data.roster.forEach(p => { if (p.imageUrl) { const img = new Image(); img.src = p.imageUrl; } });
      } else {
        this.team.set(null);
      }
    } catch (err: any) {
      this.loadError.set(err?.message || 'Failed to load team');
    } finally {
      this.loading.set(false);
    }
  }

  private async loadGamedayStats() {
    try {
      const data = await firstValueFrom(this.api.get<GamedayData | null>('/fantasy-teams/mine/gameday'));
      if (data) {
        this.gameday.set(data);
        if (data.swapWindowOpen) this.startSwapCountdown();
        else this.stopSwapCountdown();
      }
    } catch { /* supplemental */ }
  }

  async openHistoryStatPopup(player: RosterPlayer): Promise<void> {
    const roundNum = this.viewingRoundNum();
    if (roundNum === null) return;
    this.historyStatPopup.set({ player, stats: null, fp: player.avgFp, loading: true });
    try {
      const data = await firstValueFrom(this.api.get<PlayerRoundStatsResponse>(`/fantasy-teams/mine/rounds/${roundNum}/player-stats?playerId=${player.player_id}`));
      this.historyStatPopup.set({ player, stats: data.stats ?? null, fp: data.fp ?? player.avgFp, loading: false });
    } catch {
      this.historyStatPopup.set({ player, stats: null, fp: player.avgFp, loading: false });
    }
  }

  closeHistoryStatPopup(): void {
    this.historyStatPopup.set(null);
  }

  fpBreakdown(stats: HistoryPlayerStats): FpBreakdownRow[] {
    return buildFpBreakdown({
      pts: stats.pts, reb: stats.reb, ast: stats.ast, stl: stats.stl, blk: stats.blk,
      to: stats.to_val, fg3m: stats.fg3m, fgm: stats.fgm, fga: stats.fga,
      ftm: stats.ftm, fta: stats.fta, fantasy_points: stats.fantasy_points,
      oreb: stats.oreb, dreb: stats.dreb,
    });
  }

  clickSlot(idx: number) {
    const player = this.localSlots()[idx];
    if (!player) return;

    // Clicking the pending transfer slot reverts the transfer
    if (this.transferTarget()?.player_id === player.player_id) {
      this.cancelTransferTarget();
      return;
    }

    if (this.captainPickMode()) {
      if (this.hasPlayedInRound(player.player_id)) return;
      this.captainPlayerId.set(player.player_id);
      this.captainPickMode.set(false);
      this.isDirty.set(true);
      return;
    }

    // If already in swap mode and clicking a target slot — do the swap
    const from = this.swapSourceIdx();
    if (from !== null) {
      if (from === idx) { this.swapSourceIdx.set(null); return; }
      if (this.swapTargetIndices().has(idx)) {
        const slots = [...this.localSlots()];
        [slots[from], slots[idx]] = [slots[idx], slots[from]];
        this.localSlots.set(slots);
        this.isDirty.set(true);
      }
      this.swapSourceIdx.set(null);
      return;
    }

    // Default: always open popup (shows stats + swap/transfer actions)
    this.playerPopup.set(player);
  }

  posGroupLabel(pos: string): string { return this.posGroup(pos); }

  removeForTransfer(player: RosterPlayer, event: MouseEvent): void {
    event.stopPropagation();
    if (this.isViewingHistory() || !this.gameday()?.transferWindowOpen) return;
    this.swapSourceIdx.set(null);
    this.captainPickMode.set(false);
    this.selectForTransfer(player);
  }

  enterSwapMode(player: RosterPlayer, event: MouseEvent): void {
    event.stopPropagation();
    if (this.isViewingHistory()) return;
    if (this.isPlayerSwapLocked(player.player_id)) return;
    const idx = this.localSlots().findIndex(p => p?.player_id === player.player_id);
    if (idx === -1) return;
    if (this.swapSourceIdx() === idx) { this.swapSourceIdx.set(null); return; }
    this.transferTarget.set(null);
    this.captainPickMode.set(false);
    this.swapSourceIdx.set(idx);
  }

  openSwapFromPopup(player: RosterPlayer): void {
    if (this.isPlayerSwapLocked(player.player_id)) return;
    const idx = this.localSlots().findIndex(p => p?.player_id === player.player_id);
    if (idx === -1) return;
    this.swapSourceIdx.set(idx);
    this.playerPopup.set(null);
  }

  getSlotMultiplier(positionSlot: number, playerId: string): number {
    return getSlotMultiplier(positionSlot, this.captainPlayerId() === playerId);
  }

  getSlotLabel(player: RosterPlayer): string {
    if (this.captainPlayerId() === player.player_id) return 'Starter · Kapetan';
    if (player.position_slot <= 5) return 'Starter';
    if (player.position_slot === 6) return '6th Man (×0.75)';
    return 'Bench (×0.5)';
  }

  getActiveStat(player: RosterPlayer): { stat: GamedayStats; source: 'today' | 'lastnight' } | null {
    const today = this.gameday()?.playerStats[player.player_id];
    if (today) return { stat: today, source: 'today' };

    const lns = this.gameday()?.lastNightStats?.[player.player_id];
    if (lns) return { stat: { ...lns, is_live: false }, source: 'lastnight' };

    return null;
  }

  private getPositionGroup(position: string): string {
    if (position.includes('G')) return 'G';
    if (position.includes('F')) return 'F';
    return 'C';
  }

  selectForTransfer(player: RosterPlayer) {
    this.transferTarget.set(player);
    this.playerPopup.set(null);
    this.transferError.set('');
    this.showSuccess.set(false);
    // Auto-filter right panel to same position group
    this.rightFilter.set(this.getPositionGroup(player.position));
  }

  cancelTransferTarget() {
    this.transferTarget.set(null);
    this.rightFilter.set('ALL');
    this.transferError.set('');
  }

  get rightPriceTrackStyle(): string {
    const lo    = this.minPlayerPrice();
    const range = 30 - lo;
    const left  = range > 0 ? ((this.rightMinPrice() - lo) / range) * 100 : 0;
    const right = range > 0 ? ((this.rightMaxPrice() - lo) / range) * 100 : 100;
    return `linear-gradient(to right, #243447 ${left}%, #F7941D ${left}%, #F7941D ${right}%, #243447 ${right}%)`;
  }

  onRightMinPrice(e: Event): void {
    const val = +(e.target as HTMLInputElement).value;
    if (val <= this.rightMaxPrice()) { this.rightMinPrice.set(val); }
    else (e.target as HTMLInputElement).value = String(this.rightMinPrice());
  }

  onRightMaxPrice(e: Event): void {
    const val = +(e.target as HTMLInputElement).value;
    if (val >= this.rightMinPrice()) { this.rightMaxPrice.set(val); }
    else (e.target as HTMLInputElement).value = String(this.rightMaxPrice());
  }

  canTransferIn(candidate: TransferCandidate): boolean {
    const target = this.transferTarget();
    if (!target) return true;
    // Same position group
    if (this.getPositionGroup(target.position) !== this.getPositionGroup(candidate.position)) return false;
    // Affordable: remaining budget + freed slot price
    const freed = this.priceMap().get(target.player_id) ?? 0;
    return candidate.price <= this.remainingBudget() + freed + 0.01;
  }

  addFromRightPanel(candidate: TransferCandidate) {
    if (!this.isTransferMode) return;
    if (!this.canTransferIn(candidate)) return;
    const target = this.transferTarget();
    if (!target) return;
    // Show confirmation dialog instead of immediately executing
    this.pendingTransfer.set({ out: target, in: candidate });
  }

  cancelPendingTransfer() {
    this.pendingTransfer.set(null);
  }

  async confirmPendingTransfer() {
    const pending = this.pendingTransfer();
    if (!pending) return;
    this.pendingTransfer.set(null);
    await this.confirmTransfer(pending.in);
  }

  async confirmTransfer(newPlayer: TransferCandidate) {
    const target = this.transferTarget();
    const team   = this.team();
    if (!target || !team) return;

    this.savingTransfer.set(true);
    this.transferError.set('');
    try {
      await firstValueFrom(this.api.put('/fantasy-teams/transfers', {
        team_id:          team.id,
        remove_player_id: target.player_id,
        add_player_id:    newPlayer.id,
        position_slot:    target.position_slot,
      }));

      this.showSuccess.set(true);
      setTimeout(async () => {
        this.showSuccess.set(false);
        this.cancelTransferTarget();
        this.playerPopup.set(null);
        await this.loadTeam();
        this.loadGamedayStats();
        this.loadTransferCandidates();
      }, 1400);
    } catch (err: any) {
      this.transferError.set(err?.error?.error || 'Transfer failed. Try again.');
    } finally {
      this.savingTransfer.set(false);
    }
  }

  get uniqueRightTeams(): string[] {
    const teams = [...new Set(this.transferCandidates().map(p => p.team))].sort();
    return ['ALL', ...teams];
  }

  get rightPanelPlayers(): TransferCandidate[] {
    const pos  = this.rightFilter();
    const team = this.rightTeam();
    const minP = this.rightMinPrice();
    const maxP = this.rightMaxPrice();
    const sort = this.rightSort();
    const q    = this.rightSearch.toLowerCase();

    let list = this.transferCandidates().filter(p => {
      if (pos !== 'ALL' && !p.position.includes(pos)) return false;
      if (team !== 'ALL' && p.team !== team) return false;
      if (p.price < minP || p.price > maxP) return false;
      if (this.rightAffordable() && p.price > (this.transferTarget() ? this.transferBudgetAvailable : this.remainingBudget())) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.team.toLowerCase().includes(q)) return false;
      // In transfer mode: enforce position group + budget
      if (this.isTransferMode && !this.canTransferIn(p)) return false;
      return true;
    });

    list = [...list].sort((a, b) => {
      switch (sort) {
        case 'price_desc': return b.price - a.price;
        case 'price_asc':  return a.price - b.price;
        case 'name':       return a.name.localeCompare(b.name);
        default:           return b.avgFp - a.avgFp;
      }
    });

    return list;
  }

  setFormation(f: string) {
    const newDefs = FORMATIONS[f] ?? FORMATIONS['2-2-1'];
    const slots = [...this.localSlots()];

    // Pool: starters first so they're preferred over bench players
    const pool = [...slots.slice(0, 5), ...slots.slice(5)];
    const usedIds = new Set<string>();
    const newStarters: (RosterPlayer | null)[] = new Array(5).fill(null);

    for (let i = 0; i < 5; i++) {
      const needed = this.posGroup(newDefs[i].pos);
      const match = pool.find(p => p !== null && !usedIds.has(p.player_id) && this.posGroup(p.position) === needed);
      if (match) {
        newStarters[i] = match;
        usedIds.add(match.player_id);
      }
    }

    // Remaining players fill bench in original pool order (displaced starters come before bench)
    const newBench: (RosterPlayer | null)[] = new Array(5).fill(null);
    let bi = 0;
    for (const p of pool) {
      if (p !== null && !usedIds.has(p.player_id) && bi < 5) newBench[bi++] = p;
    }

    this.localSlots.set([...newStarters, ...newBench]);
    this.selectedFormation.set(f);
    this.isDirty.set(true);
  }

  toggleCaptainMode() {
    this.captainPickMode.set(!this.captainPickMode());
    if (!this.captainPickMode()) return;
    this.swapSourceIdx.set(null);
    this.playerPopup.set(null);
  }

  openCaptainModal() {
    if (this.isViewingHistory()) return;
    this.pendingCaptainId.set(this.captainPlayerId());
    this.captainModalOpen.set(true);
    this.swapSourceIdx.set(null);
    this.transferTarget.set(null);
  }

  confirmCaptain() {
    const id = this.pendingCaptainId();
    if (id) {
      this.captainPlayerId.set(id);
      this.isDirty.set(true);
    }
    this.captainModalOpen.set(false);
    this.pendingCaptainId.set(null);
  }

  closeCaptainModal() {
    this.captainModalOpen.set(false);
    this.pendingCaptainId.set(null);
  }

  clearCaptain() {
    this.captainPlayerId.set(null);
    this.captainPickMode.set(false);
    this.isDirty.set(true);
  }

  async saveLineup() {
    if (!this.team() || !this.isDirty()) return;
    this.savingLineup.set(true);
    this.saveError.set('');
    try {
      const slots = this.localSlots()
        .map((p, i) => p ? { player_id: p.player_id, position_slot: i + 1 } : null)
        .filter(Boolean);

      await firstValueFrom(this.api.put('/fantasy-teams/mine/lineup', {
        formation:         this.selectedFormation(),
        captain_player_id: this.captainPlayerId(),
        slots,
      }));

      await this.loadTeam();
      this.loadGamedayStats();
    } catch (err: any) {
      this.saveError.set(err?.error?.error || 'Save failed');
    } finally {
      this.savingLineup.set(false);
    }
  }

  slotLeft  = slotLeft;
  slotTop   = slotTop;
  lastName  = lastName;
  getInitials = getInitials;

  onImgError(player: { imgError: boolean }) { player.imgError = true; }

  get transferDeadlineLabel(): string {
    const gd = this.gameday();
    if (!gd?.transferWindowOpen || !gd.nextGameDate) return '';

    // Use ISO timestamp — display in Croatian local time
    if (gd.nextGameIso) {
      const d = new Date(gd.nextGameIso);
      const tz = TZ_LOCAL;
      const time = d.toLocaleTimeString('hr', { hour: '2-digit', minute: '2-digit', timeZone: tz });
      const gameDay = d.toLocaleDateString('en-CA', { timeZone: tz });
      const todayCet = new Date().toLocaleDateString('en-CA', { timeZone: tz });
      if (gameDay === todayCet) return `do ${time}`;
      const dateStr = d.toLocaleDateString('hr', { day: 'numeric', month: 'short', timeZone: tz });
      return `do ${dateStr} ${time}`;
    }

    // Fallback to game_time string
    const todayStr = new Date().toISOString().slice(0, 10);
    if (gd.nextGameDate === todayStr && gd.nextGameTime) {
      return `do ${gd.nextGameTime}h`;
    }
    const d = new Date(gd.nextGameDate + 'T12:00:00');
    const dateStr = d.toLocaleDateString('hr', { day: 'numeric', month: 'short' });
    return gd.nextGameTime ? `do ${dateStr} ${gd.nextGameTime}h` : `do ${dateStr}`;
  }

  swapCountdown = signal<string>('');
  private swapCountdownInterval: ReturnType<typeof setInterval> | null = null;

  private getSwapDeadlineMs(): number | null {
    const gd = this.gameday();
    if (!gd?.swapWindowOpen) return null;

    if (gd.nextGameIso) {
      return new Date(gd.nextGameIso).getTime() - 15 * 60 * 1000;
    }

    if (gd.nextGameTime && gd.nextGameDate) {
      const [hh, mm] = gd.nextGameTime.split(':').map(Number);
      const dateObj = new Date(gd.nextGameDate + 'T12:00:00');
      if (hh < 6) dateObj.setDate(dateObj.getDate() + 1);
      dateObj.setHours(hh, mm || 0, 0, 0);
      return dateObj.getTime() - 15 * 60 * 1000;
    }
    return null;
  }

  private startSwapCountdown(): void {
    this.stopSwapCountdown();
    const tick = () => {
      const deadlineMs = this.getSwapDeadlineMs();
      if (!deadlineMs) { this.swapCountdown.set(''); return; }
      const diff = deadlineMs - Date.now();
      if (diff <= 0) { this.swapCountdown.set('0:00'); return; }
      const h = Math.floor(diff / 3600000);
      const m = Math.floor((diff % 3600000) / 60000);
      const s = Math.floor((diff % 60000) / 1000);
      this.swapCountdown.set(h > 0 ? `${h}h ${m}m` : `${m}m ${s}s`);
    };
    tick();
    this.swapCountdownInterval = setInterval(tick, 1000);
  }

  private stopSwapCountdown(): void {
    if (this.swapCountdownInterval) {
      clearInterval(this.swapCountdownInterval);
      this.swapCountdownInterval = null;
    }
  }

  getPlayerRoundFp(player: RosterPlayer): number {
    const active = this.getActiveStat(player);
    if (!active) return 0;
    const mult = this.getSlotMultiplier(player.position_slot, player.player_id);
    return Math.round(active.stat.fantasy_points * mult * 10) / 10;
  }

  hasPlayedInRound(playerId: string): boolean {
    return !!this.gameday()?.playerStats[playerId];
  }

  // Bench player who played = fully locked (can't initiate swap)
  isPlayerSwapLocked(playerId: string): boolean {
    const slot = this.localSlots().find(p => p?.player_id === playerId);
    if (!slot || slot.position_slot <= 6) return false;
    return this.hasPlayerPlayed(playerId);
  }

  // Player who played = can't be a swap target (can't be moved INTO a higher slot)
  isPlayerTargetLocked(playerId: string): boolean {
    return this.hasPlayerPlayed(playerId);
  }

  private hasPlayerPlayed(playerId: string): boolean {
    const gd = this.gameday();
    if (!gd) return false;
    if (gd.playerStats[playerId]) return true;
    const gs = gd.playerGames[playerId]?.gameStatus;
    return gs === 'live' || gs === 'final';
  }

  isLive(player: RosterPlayer): boolean {
    return this.gameday()?.playerStats[player.player_id]?.is_live ?? false;
  }

  getGameInfo(player: RosterPlayer): { type: 'live' | 'final' | 'scheduled' | 'lastnight' | 'avg'; text: string } {
    const gd = this.gameday();

    // Round stats (playerStats) always show — these are current round data
    const roundStat = gd?.playerStats[player.player_id];
    if (roundStat) {
      const mult = this.getSlotMultiplier(player.position_slot, player.player_id);
      const fp   = Math.round(roundStat.fantasy_points * mult * 10) / 10;
      const type = roundStat.is_live ? 'live' : 'final';
      return { type, text: `${fp.toFixed(1)} FP` };
    }

    // Last night stats only show when transfers are closed (during active round)
    if (!gd?.transferWindowOpen) {
      const lns = gd?.lastNightStats?.[player.player_id];
      if (lns) {
        const mult = this.getSlotMultiplier(player.position_slot, player.player_id);
        const fp   = Math.round(lns.fantasy_points * mult * 10) / 10;
        return { type: 'lastnight', text: `${fp.toFixed(1)} FP` };
      }
    }

    const pg = gd?.playerGames[player.player_id];
    if (pg) {
      const prefix = pg.homeAway === 'away' ? '@' : 'vs';
      let suffix = '';
      if (!pg.isToday && pg.gameTime) {
        // gameTime contains the date string (YYYY-MM-DD) for future games
        const d = new Date(pg.gameTime + 'T12:00:00');
        suffix = ` ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
      } else if (pg.isToday && pg.gameTime) {
        suffix = ' ' + pg.gameTime;
      }
      return { type: 'scheduled', text: `${prefix} ${pg.opponent}${suffix}` };
    }

    return { type: 'avg', text: '—' };
  }

  getStatBreakdown(player: RosterPlayer): { rows: StatRow[]; total: number; mult: number; multiplied: number } | null {
    const active = this.getActiveStat(player);
    if (!active) return null;

    const gs   = active.stat;
    const mult = this.getSlotMultiplier(player.position_slot, player.player_id);
    const bpRows = buildFpBreakdown(gs);
    const rows: StatRow[] = bpRows.map(r => ({ label: r.label, rawValue: r.value, multiplier: '', fp: Math.round(r.fp * 100) / 100 }));

    return {
      rows,
      total:      gs.fantasy_points,
      mult,
      multiplied: Math.round(gs.fantasy_points * mult * 100) / 100,
    };
  }

  private subscribeToRealtime(): void {
    const supabase = this.auth.getSupabaseClient();
    const teamId   = this.team()?.id;

    // Player stats (filtered to today's date to reduce traffic)
    const todayET = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
    const etDate = new Date(todayET);
    const gameDate = `${etDate.getFullYear()}-${String(etDate.getMonth()+1).padStart(2,'0')}-${String(etDate.getDate()).padStart(2,'0')}`;
    this.realtimeChannel = supabase
      .channel('myteam-live')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'player_game_stats', filter: `game_date=eq.${gameDate}` },
        (payload) => this.handleStatUpdate(payload.new as any)
      )
      .subscribe();

    // Team score → server je source of truth za round_points (s multiplierima)
    if (teamId) {
      this.teamScoreChannel = supabase
        .channel('myteam-score')
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'fantasy_teams', filter: `id=eq.${teamId}` },
          (payload) => this.handleTeamScoreUpdate(payload.new as any)
        )
        .subscribe();
    }
  }

  private handleStatUpdate(row: any): void {
    if (!row?.player_id) return;
    const pid = String(row.player_id);
    if (!this.rosterPlayerIds.has(pid)) return;

    const stat: GamedayStats = {
      pts:            row.pts            || 0,
      reb:            row.reb            || 0,
      ast:            row.ast            || 0,
      stl:            row.stl            || 0,
      blk:            row.blk            || 0,
      to:             row.turnovers      || 0,
      fg3m:           row.fg3m           || 0,
      fgm:            row.fgm            || 0,
      fga:            row.fga            || 0,
      ftm:            row.ftm            || 0,
      fta:            row.fta            || 0,
      fantasy_points: row.fantasy_points || 0,
      is_live:        row.is_live        || false,
    };

    this.gameday.update(gd => {
      if (!gd) return gd;
      return { ...gd, playerStats: { ...gd.playerStats, [pid]: stat } };
    });
  }

  private handleTeamScoreUpdate(row: any): void {
    if (!row?.id) return;
    this.team.update(t => t ? {
      ...t,
      round_points: row.round_points ?? t.round_points,
      total_points: row.total_points ?? t.total_points,
    } : t);
  }

  ngOnDestroy(): void {
    const supabase = this.auth.getSupabaseClient();
    if (this.realtimeChannel)  supabase.removeChannel(this.realtimeChannel);
    if (this.teamScoreChannel) supabase.removeChannel(this.teamScoreChannel);
    this.stopSwapCountdown();
  }

  @HostListener('document:keydown.escape')
  onEscape() {
    if (this.pendingTransfer())        { this.pendingTransfer.set(null); return; }
    if (this.playerPopup())            { this.playerPopup.set(null); this.swapSourceIdx.set(null); return; }
    if (this.roundDropdownOpen())      { this.roundDropdownOpen.set(false); return; }
    if (this.formationMenuOpen())      { this.formationMenuOpen.set(false); return; }
    if (this.transferTarget())         { this.cancelTransferTarget(); return; }
    if (this.captainPickMode())        { this.captainPickMode.set(false); return; }
    if (this.swapSourceIdx() !== null) { this.swapSourceIdx.set(null); return; }
  }

  @HostListener('document:click', ['$event'])
  onDocClick(e: MouseEvent) {
    const t = e.target as HTMLElement;
    if (this.roundDropdownOpen() && !t.closest('.rp-round-selector')) this.roundDropdownOpen.set(false);
    if (this.formationMenuOpen() && !t.closest('.fm-mobile-picker')) this.formationMenuOpen.set(false);
  }

  private async loadRounds() {
    try {
      const [data, currentRound] = await Promise.all([
        firstValueFrom(this.api.get<RoundSummary[]>('/fantasy-teams/mine/rounds'))
          .then(d => Array.isArray(d) ? d : []).catch(() => [] as RoundSummary[]),
        firstValueFrom(this.api.get<CurrentRoundInfo>('/rounds/current'))
          .catch(() => null as CurrentRoundInfo | null),
      ]);
      this.rounds.set(data);
      this.currentRoundInfo.set(currentRound);
    } catch {
      this.rounds.set([]);
    }
  }

  async selectRound(num: number | null) {
    this.viewingRoundNum.set(num);
    if (num === null) {
      this.viewingRoundDetail.set(null);
      return;
    }
    this.roundDetailLoading.set(true);
    this.viewingRoundDetail.set(null);
    try {
      const data = await firstValueFrom(this.api.get<RoundDetail>(`/fantasy-teams/mine/rounds/${num}`))
        .catch(() => null as RoundDetail | null);
      if (data) {
        data.roster = data.roster.map(p => ({ ...p, imgError: false }));
        this.viewingRoundDetail.set(data);
      }
    } finally {
      this.roundDetailLoading.set(false);
    }
  }

  slotLabel(positionSlot: number): string {
    if (positionSlot <= 5)  return 'Starter';
    if (positionSlot === 6) return '6th';
    return 'Bench';
  }

  formatRoundDates(startDate?: string, endDate?: string): string {
    if (!startDate || !endDate) return '';
    const fmt = (d: string) => { const [, m, day] = d.split('-'); return `${parseInt(day)}.${parseInt(m)}.`; };
    return `${fmt(startDate)} – ${fmt(endDate)}`;
  }

  private async loadTransferCandidates() {
    this.transferLoading.set(true);
    try {
      const allPlayers = await this.playersService.loadPlayers({ season: SEASON, limit: 700 });

      // Build price map from DB prices (nba_players.price column)
      const priceMap = new Map<string, number>();
      for (const p of allPlayers) {
        priceMap.set(p.id, p.price ?? 4);
      }
      this.priceMap.set(priceMap);

      const currentIds = new Set(this.team()?.roster.map(p => p.player_id) ?? []);
      this.transferCandidates.set(
        allPlayers
          .filter(p => !currentIds.has(p.id))
          .map(p => {
            const avgFp = p.stats?.fantasy_ppg ?? 0;
            return {
              id:       p.id,
              name:     p.fullName || `${p.firstName} ${p.lastName}`,
              team:     p.team?.abbreviation ?? '—',
              position: p.position ?? '—',
              price:    p.price ?? 4,
              avgFp,
              stats:    { pts: p.stats?.pts ?? 0, reb: p.stats?.reb ?? 0, ast: p.stats?.ast ?? 0 },
              imageUrl: playerHeadshotUrl(p.id),
              imgError: false,
            };
          })
          .sort((a, b) => b.price - a.price)
      );
      this.rightMinPrice.set(this.minPlayerPrice());
    } finally {
      this.transferLoading.set(false);
    }
  }
}
