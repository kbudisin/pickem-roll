import { Component, signal, computed, inject, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { NavbarComponent } from '../../shared/components/navbar/navbar.component';
import { PlayerDetailComponent } from '../../shared/components/player-detail/player-detail.component';
import { PlayersService, Player } from '../../core/services/players.service';
import { FantasyTeamService } from '../../core/services/fantasy-team.service';
import { ApiService } from '../../core/services/api.service';
import { FORMATIONS, ALL_FORMATION_KEYS } from '../../shared/constants/formations';
import { SEASON, BUDGET, ROSTER_SIZE, STARTER_COUNT, SIXTH_IDX, BENCH_START, FREE_XFERS } from '../../shared/constants/app';
import { getInitials, lastName, slotLeft, slotTop, playerHeadshotUrl } from '../../shared/utils/player.util';

interface PickPlayer {
  id: string; name: string; team: string; teamName: string; position: string;
  price: number; avgFp: number;
  stats: { pts: number; reb: number; ast: number };
  imageUrl: string; imgError: boolean; isOriginal?: boolean;
}

const POS_FILTER_MAP: Record<string, string> = {
  ALL: 'ALL', PG: 'G', SG: 'G', SF: 'F', PF: 'F', C: 'C',
};



@Component({
  selector: 'app-create-team',
  standalone: true,
  imports: [CommonModule, FormsModule, NavbarComponent, PlayerDetailComponent],
  templateUrl: './create-team.component.html',
  styleUrl: './create-team.component.scss',
})
export class CreateTeamComponent implements OnInit {
  private router  = inject(Router);
  private playerS = inject(PlayersService);
  private teamSvc = inject(FantasyTeamService);
  private api     = inject(ApiService);

  teamName      = '';
  teamNameError = signal('');
  showNameModal = signal(false);
  detailPlayerId = signal<string | null>(null);


  allPlayers = signal<PickPlayer[]>([]);
  loading    = signal(true);

  // 0-4 = starters, 5 = 6th man (75%), 6-9 = bench (50%)
  roster         = signal<(PickPlayer | null)[]>(Array(ROSTER_SIZE).fill(null));
  originalRoster = signal<(PickPlayer | null)[]>(Array(ROSTER_SIZE).fill(null));

  selectedFormation = signal('2-2-1');

  activeSlotIdx = signal<number | null>(null);

  captainPickMode = signal(false);
  captainIdx      = signal<number | null>(null);

  isTransferMode = signal(false);
  existingTeamId = signal<string | null>(null);

  transfersUsed = computed(() => {
    const orig = this.originalRoster();
    const curr = this.roster();
    let count = 0;
    for (let i = 0; i < ROSTER_SIZE; i++) {
      if (orig[i]?.isOriginal && (!curr[i] || curr[i]!.id !== orig[i]!.id)) count++;
    }
    return count;
  });

  saving    = signal(false);
  saveError = signal('');

  positionFilter = signal('ALL');
  teamFilter     = signal('ALL');
  minPrice       = signal<number>(4);
  maxPrice       = signal<number>(30);
  affordable     = signal<boolean>(false);
  sortBy         = signal<'fp' | 'price_asc' | 'price_desc' | 'name'>('fp');
  searchQuery    = signal('');

  readonly POS_LIMITS = { G: 4, F: 4, C: 2 } as const;

  readonly SORT_OPTIONS = [
    { label: 'Avg FP ↓',  value: 'fp'         },
    { label: 'Price ↓',   value: 'price_desc'  },
    { label: 'Price ↑',   value: 'price_asc'   },
    { label: 'Name A–Z',  value: 'name'        },
  ];

  readonly PAGE_SIZE = 20;
  currentPage = signal(0);

  readonly BUDGET         = BUDGET;
  readonly ROSTER_SIZE    = ROSTER_SIZE;
  readonly SIXTH_IDX      = SIXTH_IDX;
  readonly BENCH_INDICES  = [6, 7, 8, 9] as const;
  readonly FREE_XFERS     = FREE_XFERS;
  readonly POS_TABS       = ['ALL', 'G', 'F', 'C'];
  readonly ALL_FORMATIONS = ALL_FORMATION_KEYS;

  starterSlotDefs = computed(() => FORMATIONS[this.selectedFormation()]);

  usedBudget      = computed(() => this.roster().reduce((s, p) => s + (p?.price ?? 0), 0));
  remainingBudget = computed(() => BUDGET - this.usedBudget());
  filledCount     = computed(() => this.roster().filter(Boolean).length);
  rosterComplete  = computed(() => this.filledCount() === ROSTER_SIZE);

  captainPlayer = computed(() => {
    const i = this.captainIdx();
    return i !== null ? this.roster()[i] : null;
  });

  uniqueTeams = computed(() => {
    const map = new Map<string, string>();
    for (const p of this.allPlayers()) {
      if (!map.has(p.team)) map.set(p.team, p.teamName);
    }
    const sorted = [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    return [{ abbr: 'ALL', name: 'All Teams' }, ...sorted.map(([abbr, name]) => ({ abbr, name }))];
  });

  inRosterIds = computed(() => new Set(this.roster().filter(Boolean).map(p => p!.id)));

  minPlayerPrice = computed(() => {
    const prices = this.allPlayers().map(p => p.price);
    return prices.length ? Math.min(...prices) : 0;
  });

  // Count G / F / C across all 10 slots
  posGroupCount = computed(() => {
    const g = { G: 0, F: 0, C: 0 };
    for (const p of this.roster()) {
      if (!p) continue;
      const grp = this.getPosGroup(p.position);
      if (grp) g[grp]++;
    }
    return g;
  });

  filteredPlayers = computed(() => {
    const pos      = this.positionFilter();
    const team     = this.teamFilter();
    const maxP     = this.maxPrice();
    const sort     = this.sortBy();
    const q        = this.searchQuery().toLowerCase();
    const inRos    = this.inRosterIds();
    const posKey   = POS_FILTER_MAP[pos] ?? pos;
    const budget   = this.remainingBudget();

    const filtered = this.allPlayers().filter(p => {
      if (inRos.has(p.id)) return false;
      if (posKey !== 'ALL' && !p.position.includes(posKey)) return false;
      if (team !== 'ALL' && p.team !== team) return false;
      if (p.price < this.minPrice()) return false;
      if (p.price > this.maxPrice()) return false;
      if (this.affordable() && p.price > this.remainingBudget()) return false;
      if (q && !p.name.toLowerCase().includes(q) && !p.team.toLowerCase().includes(q) && !p.teamName.toLowerCase().includes(q)) return false;
      return true;
    });

    return [...filtered].sort((a, b) => {
      switch (sort) {
        case 'fp':         return b.avgFp   - a.avgFp;
        case 'price_desc': return b.price   - a.price;
        case 'price_asc':  return a.price   - b.price;
        case 'name':       return a.name.localeCompare(b.name);
        default:           return 0;
      }
    });
  });

  pagedPlayers = computed(() => {
    const s = this.currentPage() * this.PAGE_SIZE;
    return this.filteredPlayers().slice(s, s + this.PAGE_SIZE);
  });

  totalPages = computed(() => Math.ceil(this.filteredPlayers().length / this.PAGE_SIZE));

  async ngOnInit() {
    await this.loadPlayers();

    const team = this.teamSvc.myTeam();
    if (team) {
      this.isTransferMode.set(true);
      this.existingTeamId.set(team.id);
      this.teamName = team.name;
      await this.loadExistingRoster();
    }
  }


  private async loadPlayers() {
    this.loading.set(true);
    try {
      const res    = await this.playerS.loadPlayers({ season: SEASON, limit: 700, offset: 0 });
      const sorted = [...res].sort((a, b) => (b.price ?? 4) - (a.price ?? 4));
      this.allPlayers.set(sorted.map(p => this.toPickPlayer(p, p.price ?? 4)));
      this.minPrice.set(this.minPlayerPrice());
    } finally {
      this.loading.set(false);
    }
  }

  private async loadExistingRoster() {
    try {
      const data = await firstValueFrom(this.api.get<{ roster: { player_id: string; position_slot: number }[]; formation?: string; captain_player_id?: string | null } | null>('/fantasy-teams/mine/full'));
      if (!data?.roster) return;

      const allP     = this.allPlayers();
      const newRoster: (PickPlayer | null)[] = Array(ROSTER_SIZE).fill(null);

      for (const slot of data.roster) {
        const idx = slot.position_slot - 1;
        if (idx < 0 || idx >= ROSTER_SIZE) continue;
        const pick = allP.find(p => p.id === slot.player_id);
        if (pick) newRoster[idx] = { ...pick, isOriginal: true };
      }

      this.roster.set(newRoster);
      this.originalRoster.set([...newRoster]);

      if (data.formation && FORMATIONS[data.formation]) {
        this.selectedFormation.set(data.formation);
      }
    } catch { /* silently ignore */ }
  }

  private toPickPlayer(p: Player, price: number): PickPlayer {
    const avgFp = p.stats?.fantasy_ppg ?? 0;
    const city     = p.team?.city ?? '';
    const tname    = p.team?.name ?? '';
    return {
      id:       p.id,
      name:     p.fullName || `${p.firstName} ${p.lastName}`,
      team:     p.team?.abbreviation ?? '—',
      teamName: city && tname ? `${city} ${tname}` : (p.team?.abbreviation ?? '—'),
      position: p.position ?? '—',
      price,
      avgFp,
      stats: { pts: p.stats?.pts ?? 0, reb: p.stats?.reb ?? 0, ast: p.stats?.ast ?? 0 },
      imageUrl: playerHeadshotUrl(p.id),
      imgError: false,
    };
  }

  selectSlot(idx: number): void {
    if (this.captainPickMode()) {
      const p = this.roster()[idx];
      if (p && idx < STARTER_COUNT) this.captainIdx.set(this.captainIdx() === idx ? null : idx);
      this.captainPickMode.set(false);
      return;
    }

    const wasActive = this.activeSlotIdx() === idx;
    this.activeSlotIdx.set(wasActive ? null : idx);

    if (!wasActive) {
      const slotPos = idx < STARTER_COUNT ? FORMATIONS[this.selectedFormation()][idx].pos : 'ALL';
      this.positionFilter.set(POS_FILTER_MAP[slotPos] ?? 'ALL');
      this.currentPage.set(0);
    }
  }

  removeFromSlot(idx: number, ev: Event): void {
    ev.stopPropagation();
    const removed = this.roster()[idx];
    if (!removed) return;

    if (this.isTransferMode() && removed.isOriginal && this.transfersUsed() >= FREE_XFERS) return;

    const r = [...this.roster()];
    r[idx] = null;
    this.roster.set(r);
    if (this.captainIdx() === idx) this.captainIdx.set(null);
  }

  getPosGroup(pos: string): 'G' | 'F' | 'C' | null {
    if (pos.includes('G')) return 'G';
    if (pos.includes('F')) return 'F';
    if (pos.includes('C')) return 'C';
    return null;
  }

  canAddPlayer(player: PickPlayer): boolean {
    if (this.inRosterIds().has(player.id)) return false;

    const activeIdx = this.activeSlotIdx();

    // Budget check — account for player being replaced
    const freed = (activeIdx !== null ? this.roster()[activeIdx]?.price : 0) ?? 0;
    if (this.usedBudget() - freed + player.price > BUDGET) return false;

    // Position group limit check
    const group = this.getPosGroup(player.position);
    if (group) {
      const counts        = this.posGroupCount();
      const replaced      = activeIdx !== null ? this.roster()[activeIdx] : null;
      const replacedGroup = replaced ? this.getPosGroup(replaced.position) : null;
      const effective     = counts[group] - (replacedGroup === group ? 1 : 0);
      if (effective >= this.POS_LIMITS[group]) return false;
    }

    // Starter slot position validation — G only in G slots, F in F, C in C
    if (activeIdx !== null && activeIdx < STARTER_COUNT) {
      const slotPos = FORMATIONS[this.selectedFormation()][activeIdx].pos;
      if (!this.posMatchesSlot(player, slotPos)) return false;
    }

    // Slot availability check
    if (activeIdx !== null) return true;
    return this.findBestSlot(player) !== -1;
  }

  private posMatchesSlot(player: PickPlayer, slotPos: string): boolean {
    return (
      ((slotPos === 'PG' || slotPos === 'SG') && player.position.includes('G')) ||
      ((slotPos === 'SF' || slotPos === 'PF') && player.position.includes('F')) ||
      (slotPos === 'C'                        && player.position.includes('C'))
    );
  }

  addPlayer(player: PickPlayer): void {
    if (!this.canAddPlayer(player)) return;

    const activeIdx = this.activeSlotIdx();
    const targetIdx = activeIdx !== null ? activeIdx : this.findBestSlot(player);
    if (targetIdx === -1) return;

    const r = [...this.roster()];
    r[targetIdx] = player;
    this.roster.set(r);
    if (activeIdx !== null) this.activeSlotIdx.set(null);
    this.currentPage.set(0);

    // Auto-assign captain when roster is complete and none is set
    if (this.captainIdx() === null && r.filter(Boolean).length === ROSTER_SIZE) {
      const starters = r.slice(0, STARTER_COUNT).filter(Boolean) as PickPlayer[];
      const best = starters.reduce((a, b) => (b.price > a.price ? b : a), starters[0]);
      const idx = r.indexOf(best);
      if (idx >= 0) this.captainIdx.set(idx);
    }
  }

  private findBestSlot(player: PickPlayer): number {
    const r     = this.roster();
    const slots = FORMATIONS[this.selectedFormation()];

    // Position-matched starter slot only — no fallback to wrong-position starters
    for (let i = 0; i < STARTER_COUNT; i++) {
      if (r[i] !== null) continue;
      if (this.posMatchesSlot(player, slots[i].pos)) return i;
    }
    // 6th man (any position)
    if (r[SIXTH_IDX] === null) return SIXTH_IDX;
    // Bench (any position)
    for (let i = BENCH_START; i < ROSTER_SIZE; i++) { if (r[i] === null) return i; }
    return -1;
  }

  onFilterChange(): void { this.currentPage.set(0); }

  toggleAffordable(): void {
    const next = !this.affordable();
    this.affordable.set(next);
    if (next) {
      // Snap slider max to remaining budget (rounded down to nearest 0.5)
      const budget = Math.floor(this.remainingBudget() * 2) / 2;
      this.maxPrice.set(Math.min(budget, 30));
      this.minPrice.set(this.minPlayerPrice());
    } else {
      this.maxPrice.set(30);
    }
    this.currentPage.set(0);
  }

  get priceTrackStyle(): string {
    const lo    = this.minPlayerPrice();
    const range = 30 - lo;
    const left  = range > 0 ? ((this.minPrice() - lo) / range) * 100 : 0;
    const right = range > 0 ? ((this.maxPrice() - lo) / range) * 100 : 100;
    return `linear-gradient(to right, #243447 ${left}%, #F7941D ${left}%, #F7941D ${right}%, #243447 ${right}%)`;
  }

  onMinPrice(e: Event): void {
    const val = +(e.target as HTMLInputElement).value;
    if (val <= this.maxPrice()) { this.minPrice.set(val); this.currentPage.set(0); }
    else (e.target as HTMLInputElement).value = String(this.minPrice());
  }

  onMaxPrice(e: Event): void {
    const val = +(e.target as HTMLInputElement).value;
    if (val >= this.minPrice()) { this.maxPrice.set(val); this.currentPage.set(0); }
    else (e.target as HTMLInputElement).value = String(this.maxPrice());
  }

  setFormation(f: string): void {
    if (f === this.selectedFormation()) return;

    if (this.isTransferMode()) {
      // Transfer mode: just update the visual — don't reshuffle original slots
      this.selectedFormation.set(f);
      this.activeSlotIdx.set(null);
      return;
    }

    const oldRoster    = this.roster();
    const oldCaptainId = this.captainIdx() !== null ? oldRoster[this.captainIdx()!]?.id : null;

    // Collect all players, starters first so they get slot priority
    const allPlayers = [
      ...oldRoster.slice(0, STARTER_COUNT),
      oldRoster[SIXTH_IDX],
      ...oldRoster.slice(BENCH_START),
    ].filter(Boolean) as PickPlayer[];

    this.selectedFormation.set(f);

    const slots     = FORMATIONS[f];
    const newRoster: (PickPlayer | null)[] = Array(ROSTER_SIZE).fill(null);
    const used      = new Set<string>();

    // Fill each starter slot with the first matching unassigned player
    for (let i = 0; i < STARTER_COUNT; i++) {
      const match = allPlayers.find(p => !used.has(p.id) && this.posMatchesSlot(p, slots[i].pos));
      if (match) { newRoster[i] = match; used.add(match.id); }
    }

    // Remaining players spill onto bench in order
    const benchSlots = [SIXTH_IDX, BENCH_START, BENCH_START + 1, BENCH_START + 2, BENCH_START + 3];
    let bi = 0;
    for (const p of allPlayers) {
      if (!used.has(p.id) && bi < benchSlots.length) {
        newRoster[benchSlots[bi++]] = p;
        used.add(p.id);
      }
    }

    this.roster.set(newRoster);

    // Keep captain only if they're still a starter
    if (oldCaptainId) {
      const newIdx = newRoster.slice(0, STARTER_COUNT).findIndex(p => p?.id === oldCaptainId);
      this.captainIdx.set(newIdx >= 0 ? newIdx : null);
    } else {
      this.captainIdx.set(null);
    }

    this.activeSlotIdx.set(null);
  }

  toggleCaptainMode(): void { this.captainPickMode.update(m => !m); }

  saveTeam(): void {
    if (!this.rosterComplete()) return;
    if (!this.isTransferMode() && !this.teamName.trim()) {
      this.showNameModal.set(true);
      return;
    }
    this.doSave();
  }

  async confirmName(): Promise<void> {
    const val = this.teamName.trim();
    if (val.length < 3) { this.teamNameError.set('Ime mora imati najmanje 3 znaka.'); return; }
    this.teamNameError.set('');
    this.showNameModal.set(false);
    this.doSave();
  }

  private async doSave(): Promise<void> {
    this.saving.set(true);
    this.saveError.set('');
    try {
      if (this.isTransferMode()) {
        await this.saveTransfers();
      } else {
        await this.createNewTeam();
      }
      this.router.navigate(['/my-team']);
    } catch (err: any) {
      this.saveError.set(err?.error?.error || err?.message || 'Error saving team.');
    } finally {
      this.saving.set(false);
    }
  }

  private async createNewTeam(): Promise<void> {
    const r        = this.roster() as PickPlayer[];
    const starters = r.slice(0, STARTER_COUNT).map(p => p.id);
    const bench    = r.slice(SIXTH_IDX).map(p => p.id);

    // Auto-captain: pick the most expensive starter (or user's manual pick)
    let captainId: string | undefined;
    if (this.captainIdx() !== null) {
      captainId = r[this.captainIdx()!]?.id;
    } else {
      const starterPlayers = r.slice(0, STARTER_COUNT);
      const best = starterPlayers.reduce((a, b) => (b.price > a.price ? b : a), starterPlayers[0]);
      captainId = best?.id;
    }

    await firstValueFrom(this.teamSvc.createTeam({
      name:      this.teamName.trim(),
      formation: this.selectedFormation(),
      starters,
      bench,
      captainId,
    }));
  }

  private async saveTransfers(): Promise<void> {
    const orig   = this.originalRoster();
    const curr   = this.roster() as PickPlayer[];
    const teamId = this.existingTeamId()!;
    const calls  = [];

    for (let i = 0; i < ROSTER_SIZE; i++) {
      if (orig[i]?.id === curr[i]?.id) continue;
      if (orig[i] && curr[i]) {
        calls.push(firstValueFrom(this.teamSvc.makeTransfer({
          team_id:          teamId,
          remove_player_id: orig[i]!.id,
          add_player_id:    curr[i]!.id,
          position_slot:    i + 1,
        })));
      }
    }

    await Promise.all(calls);
  }

  onImgError(player: PickPlayer): void { player.imgError = true; }

  getInitials = getInitials;
  lastName    = lastName;
  slotLeft    = slotLeft;
  slotTop     = slotTop;
}
