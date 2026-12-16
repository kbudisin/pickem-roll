import { Component, signal, computed, inject, OnInit, OnDestroy, HostListener, ViewChild, ElementRef, AfterViewChecked } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { NavbarComponent } from '../../shared/components/navbar/navbar.component';
import { ApiService } from '../../core/services/api.service';
import { AuthService } from '../../core/services/auth.service';
import { RealtimeChannel } from '@supabase/supabase-js';

interface League {
  id: string;
  name: string;
  invite_code: string;
  scoring_type: string;
  is_private: boolean;
  is_global?: boolean;
  max_teams: number | null;
  status: string;
  owner_id: string;
  created_at: string;
  member_count?: number;
  is_full?: boolean;
}

interface LeagueMember {
  user_id: string;
  username: string;
  team: { name: string; total_points: number; round_points: number } | null;
}

interface LeagueDetail extends League {
  league_members: LeagueMember[];
}

interface RosterPlayer {
  player_id: number;
  position_slot: number;
  is_starter: boolean;
  name: string;
  position: string;
  team: string;
  imageUrl: string;
  avgFp: number;
}

interface ChatMessage {
  id: string;
  content: string;
  created_at: string;
  user_id: string;
  profiles: { username: string } | null;
}

@Component({
  selector: 'app-leagues',
  standalone: true,
  imports: [CommonModule, FormsModule, NavbarComponent],
  templateUrl: './leagues.component.html',
  styleUrl: './leagues.component.scss',
})
export class LeaguesComponent implements OnInit, OnDestroy, AfterViewChecked {
  private api  = inject(ApiService);
  private auth = inject(AuthService);

  @ViewChild('chatBottom') private chatBottom!: ElementRef;

  globalLeague  = signal<League | null>(null);
  myLeagues     = signal<League[]>([]);
  myLeaguesLoad = signal(true);
  copiedCode    = signal<string | null>(null);

  showCreateModal = signal(false);
  showJoinModal   = signal(false);

  createName     = '';
  createMaxTeams = '';
  createPrivate  = false;
  createLoading  = signal(false);
  createError    = signal('');
  createSuccess  = signal<League | null>(null);

  joinCode     = '';
  joinLoading  = signal(false);
  joinError    = signal('');
  joinSuccess  = signal<League | null>(null);

  publicLeagues = signal<League[]>([]);
  publicSearch  = '';
  publicLoading = signal(false);

  selectedLeague = signal<LeagueDetail | null>(null);
  detailLoading  = signal(false);
  showSettings   = signal(false);

  teamPopup        = signal<LeagueMember | null>(null);
  popupRoster      = signal<RosterPlayer[] | null>(null);
  popupRosterLoad  = signal(false);

  messages     = signal<ChatMessage[]>([]);
  messagesLoad = signal(false);
  messageText  = '';
  sendingMsg   = signal(false);
  private chatChannel: RealtimeChannel | null = null;
  private shouldScrollChat = false;

  showLeaveConfirm = signal(false);
  leaveLoading     = signal(false);

  mobileView     = signal<'list' | 'standings'>('list');
  mobileChatOpen = signal(false);

  get currentUserId(): string {
    return this.auth.currentUser()?.id ?? '';
  }

  get isOwner(): boolean {
    return this.selectedLeague()?.owner_id === this.currentUserId;
  }

  myRankInLeague = computed(() => {
    const league = this.selectedLeague();
    if (!league) return null;
    const idx = league.league_members.findIndex(m => m.user_id === this.currentUserId);
    return idx >= 0 ? idx + 1 : null;
  });

  ngOnInit() {
    this.loadMyLeagues();
    this.loadPublicLeagues();
  }

  ngAfterViewChecked() {
    if (this.shouldScrollChat) {
      this.scrollChatToBottom();
      this.shouldScrollChat = false;
    }
  }

  ngOnDestroy() {
    this.unsubscribeChat();
  }

  loadMyLeagues() {
    this.myLeaguesLoad.set(true);
    this.api.get<League[]>('/leagues/my/leagues').subscribe({
      next: (data) => {
        const all = data ?? [];
        this.globalLeague.set(all.find(l => l.is_global) ?? null);
        this.myLeagues.set(all.filter(l => !l.is_global));
        this.myLeaguesLoad.set(false);
        if (all.length && !this.selectedLeague() && window.innerWidth > 768) {
          this.openLeague(all.find(l => l.is_global) ?? all[0]);
        }
      },
      error: () => { this.myLeagues.set([]); this.myLeaguesLoad.set(false); },
    });
  }

  openLeague(league: League) {
    this.mobileView.set('standings');
    this.mobileChatOpen.set(false);
    this.selectedLeague.set(null);
    this.detailLoading.set(true);
    this.showSettings.set(false);
    this.messages.set([]);
    this.unsubscribeChat();

    this.api.get<LeagueDetail>(`/leagues/${league.id}`).subscribe({
      next: (data) => {
        this.selectedLeague.set(data);
        this.detailLoading.set(false);
        if (data.is_private) {
          this.loadMessages(data.id);
        }
      },
      error: () => this.detailLoading.set(false),
    });
  }

  backToList() {
    this.mobileView.set('list');
    this.mobileChatOpen.set(false);
  }

  toggleSettings() {
    this.showSettings.update(v => !v);
  }

  loadMessages(leagueId: string) {
    this.messagesLoad.set(true);
    this.api.get<ChatMessage[]>(`/leagues/${leagueId}/messages`).subscribe({
      next: (data) => {
        this.messages.set(data ?? []);
        this.messagesLoad.set(false);
        this.shouldScrollChat = true;
        this.subscribeToChat(leagueId);
      },
      error: () => this.messagesLoad.set(false),
    });
  }

  private subscribeToChat(leagueId: string) {
    this.unsubscribeChat();
    const supabase = this.auth.getSupabaseClient();
    this.chatChannel = supabase
      .channel(`league-chat-${leagueId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'league_messages', filter: `league_id=eq.${leagueId}` },
        (payload) => {
          const msg = payload.new as any;
          if (this.messages().some(m => m.id === msg.id)) return;
          const member = this.selectedLeague()?.league_members.find(m => m.user_id === msg.user_id);
          const username = member?.username
            || (msg.user_id === this.currentUserId ? this.auth.profileUsername() : null)
            || '...';
          this.messages.update(msgs => [...msgs, {
            id: msg.id, content: msg.content, created_at: msg.created_at,
            user_id: msg.user_id, profiles: { username },
          }]);
          this.shouldScrollChat = true;
        }
      )
      .subscribe();
  }

  private unsubscribeChat() {
    if (this.chatChannel) {
      this.auth.getSupabaseClient().removeChannel(this.chatChannel);
      this.chatChannel = null;
    }
  }

  sendMessage() {
    const text   = this.messageText.trim();
    const league = this.selectedLeague();
    if (!text || !league || this.sendingMsg()) return;

    this.sendingMsg.set(true);
    this.api.post<ChatMessage>(`/leagues/${league.id}/messages`, { content: text }).subscribe({
      next: (msg) => {
        this.messageText = '';
        this.sendingMsg.set(false);
        const already = this.messages().some(m => m.id === msg.id);
        if (!already) {
          this.messages.update(msgs => [...msgs, msg]);
          this.shouldScrollChat = true;
        }
      },
      error: () => this.sendingMsg.set(false),
    });
  }

  onChatKeydown(e: KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.sendMessage(); }
  }

  private scrollChatToBottom() {
    try {
      if (this.chatBottom?.nativeElement) {
        this.chatBottom.nativeElement.scrollIntoView({ behavior: 'smooth' });
      }
    } catch {}
  }

  formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString('hr', { hour: '2-digit', minute: '2-digit' });
  }

  submitCreate() {
    const name = this.createName.trim();
    if (!name) { this.createError.set('League name is required'); return; }

    this.createLoading.set(true);
    this.createError.set('');
    this.createSuccess.set(null);

    const max_teams = this.createMaxTeams ? parseInt(this.createMaxTeams) : null;
    this.api.post<League>('/leagues', { name, max_teams, is_private: this.createPrivate, scoring_type: 'standard' }).subscribe({
      next: (league) => {
        this.createSuccess.set(league);
        this.createLoading.set(false);
        this.createName = ''; this.createMaxTeams = ''; this.createPrivate = false;
        this.loadMyLeagues();
      },
      error: (e) => {
        this.createError.set(e?.error?.error || 'Failed to create league');
        this.createLoading.set(false);
      },
    });
  }

  submitJoin() {
    const code = this.joinCode.trim().toUpperCase();
    if (!code) { this.joinError.set('Enter an invite code'); return; }

    this.joinLoading.set(true);
    this.joinError.set('');
    this.joinSuccess.set(null);

    this.api.post<League>('/leagues/join', { invite_code: code }).subscribe({
      next: (league) => {
        this.joinSuccess.set(league);
        this.joinLoading.set(false);
        this.joinCode = '';
        this.loadMyLeagues();
      },
      error: (e) => {
        this.joinError.set(e?.error?.error || 'Failed to join league');
        this.joinLoading.set(false);
      },
    });
  }

  joinPublicLeague(league: League) {
    this.joinLoading.set(true);
    this.joinError.set('');
    this.api.post<League>('/leagues/join', { league_id: league.id }).subscribe({
      next: (joined) => {
        this.joinSuccess.set(joined);
        this.joinLoading.set(false);
        this.loadMyLeagues();
        this.loadPublicLeagues();
      },
      error: (e) => {
        this.joinError.set(e?.error?.error || 'Failed to join league');
        this.joinLoading.set(false);
      },
    });
  }

  loadPublicLeagues() {
    this.publicLoading.set(true);
    const q = this.publicSearch ? `?search=${encodeURIComponent(this.publicSearch)}` : '';
    this.api.get<League[]>(`/leagues/public${q}`).subscribe({
      next: (data) => { this.publicLeagues.set(data ?? []); this.publicLoading.set(false); },
      error: ()    => this.publicLoading.set(false),
    });
  }

  copyCode(code: string) {
    navigator.clipboard.writeText(code).then(() => {
      this.copiedCode.set(code);
      setTimeout(() => this.copiedCode.set(null), 2000);
    });
  }

  dismissCreateSuccess() {
    this.createSuccess.set(null);
    this.showCreateModal.set(false);
  }

  dismissJoinSuccess() {
    this.joinSuccess.set(null);
    this.showJoinModal.set(false);
  }

  getStatusLabel(s: string) { return s === 'open' ? 'Open' : s === 'active' ? 'Active' : 'Closed'; }
  getStatusClass(s: string) { return s === 'open' ? 'badge--success' : s === 'active' ? 'badge--info' : 'badge--muted'; }
  getMemberLabel(l: League)  { return l.max_teams ? `${l.member_count ?? 0} / ${l.max_teams}` : `${l.member_count ?? 0}`; }

  openTeamPopup(member: LeagueMember) {
    if (!member.team) return;
    this.teamPopup.set(member);
    this.popupRoster.set(null);
    this.popupRosterLoad.set(true);
    this.api.get<{ roster: RosterPlayer[] }>(`/fantasy-teams/by-user/${member.user_id}`).subscribe({
      next:  (data) => { this.popupRoster.set(data?.roster ?? []); this.popupRosterLoad.set(false); },
      error: ()     => { this.popupRoster.set([]);                 this.popupRosterLoad.set(false); },
    });
  }

  getStarters(roster: RosterPlayer[]) { return roster.filter(p => p.is_starter); }
  getBench(roster: RosterPlayer[])    { return roster.filter(p => !p.is_starter); }

  closeTeamPopup() {
    this.teamPopup.set(null);
    this.popupRoster.set(null);
  }

  leaveLeague() {
    const league = this.selectedLeague();
    if (!league || this.leaveLoading()) return;
    this.leaveLoading.set(true);
    this.api.delete<{ message: string }>(`/leagues/${league.id}/leave`).subscribe({
      next: () => {
        this.leaveLoading.set(false);
        this.showLeaveConfirm.set(false);
        this.selectedLeague.set(null);
        this.messages.set([]);
        this.unsubscribeChat();
        this.loadMyLeagues();
      },
      error: () => this.leaveLoading.set(false),
    });
  }

  @HostListener('document:keydown.escape')
  onEscape() {
    if (this.showLeaveConfirm()) { this.showLeaveConfirm.set(false); return; }
    if (this.teamPopup())        { this.closeTeamPopup();            return; }
    if (this.mobileChatOpen())   { this.mobileChatOpen.set(false);   return; }
    if (this.showCreateModal())  { this.showCreateModal.set(false);  return; }
    if (this.showJoinModal())    { this.showJoinModal.set(false);    return; }
  }
}
