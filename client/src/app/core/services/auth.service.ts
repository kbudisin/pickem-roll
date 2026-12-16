import { Injectable, signal } from '@angular/core';
import { createClient, SupabaseClient, User, Session } from '@supabase/supabase-js';
import { Router } from '@angular/router';
import { environment } from '../../../environments/environment';

@Injectable({ providedIn: 'root' })
export class AuthService {
  private supabase: SupabaseClient;

  currentUser     = signal<User | null>(null);
  session         = signal<Session | null>(null);
  profileUsername = signal<string>('');

  /** Resolves once the initial session check is complete */
  sessionReady: Promise<void>;
  private resolveSessionReady!: () => void;

  // Supabase fires SIGNED_IN on every tab focus / token refresh —
  // guard so profile setup runs only once per user
  private profileLoadedFor: string | null = null;

  constructor(private router: Router) {
    this.sessionReady = new Promise(resolve => {
      this.resolveSessionReady = resolve;
    });

    this.supabase = createClient(
      environment.supabaseUrl,
      environment.supabaseAnonKey,
      {
        auth: {
          // Bypass navigator.locks entirely — prevents infinite hang
          lock: async (_name: string, _timeout: number, fn: () => Promise<any>) => fn(),
        },
      }
    );

    // Fallback — if onAuthStateChange never fires, unblock the guard after 3s
    setTimeout(() => this.resolveSessionReady(), 3000);

    // IMPORTANT: callback must NOT be async — Supabase awaits every listener
    // before resolving signInWithPassword. Any await here hangs the entire login.
    this.supabase.auth.onAuthStateChange((event, session) => {
      this.session.set(session);
      this.currentUser.set(session?.user ?? null);
      this.resolveSessionReady();

      if (event === 'SIGNED_OUT') {
        this.profileUsername.set('');
        this.profileLoadedFor = null;
        return;
      }

      if (event === 'INITIAL_SESSION' && session?.user) {
        if (this.profileLoadedFor !== session.user.id) {
          this.profileLoadedFor = session.user.id;
          // Fire-and-forget — never await inside this callback
          this.loadProfile(session.user.id);
        }
      }

      if (event === 'SIGNED_IN' && session?.user) {
        if (this.profileLoadedFor !== session.user.id) {
          this.profileLoadedFor = session.user.id;
          // Fire-and-forget — never await inside this callback
          this.ensureProfile(session.user).then(() => {
            this.loadProfile(session.user.id);
          }).catch(() => {});
        }
      }
    });
  }

  // ─── Ensure profile exists (idempotent) ──────────────────
  async ensureProfile(user: User) {
    const isOAuth    = user.app_metadata?.['provider'] !== 'email';
    const oauthName  = user.user_metadata?.['full_name'] || user.user_metadata?.['name'];
    const emailPrefix = user.email?.split('@')[0] || 'Player';

    // For email users: create profile only if it doesn't exist
    if (!isOAuth) {
      // Check first, then insert — avoids upsert which needs both INSERT+UPDATE policy
      const { data: existing } = await this.supabase
        .from('profiles')
        .select('id')
        .eq('id', user.id)
        .maybeSingle();

      if (!existing) {
        await this.supabase
          .from('profiles')
          .insert({ id: user.id, username: emailPrefix });
      }
      return;
    }

    // For OAuth users: create profile OR update username if it's still the email prefix
    const { data } = await this.supabase
      .from('profiles')
      .select('username')
      .eq('id', user.id)
      .maybeSingle();

    if (!data) {
      // New profile
      await this.supabase
        .from('profiles')
        .insert({ id: user.id, username: oauthName || emailPrefix });
    } else if (!data.username || data.username === emailPrefix) {
      // Update only if username is still auto-generated
      await this.supabase
        .from('profiles')
        .update({ username: oauthName || emailPrefix })
        .eq('id', user.id);
    }
  }

  get isLoggedIn(): boolean {
    return !!this.currentUser();
  }

  getAccessToken(): string | null {
    return this.session()?.access_token ?? null;
  }

  async signUp(email: string, password: string) {
    const { data, error } = await this.supabase.auth.signUp({ email, password });

    // Profile will be created by ensureProfile on SIGNED_IN event
    return { data, error };
  }

  async getEmailByUsername(username: string): Promise<string | null> {
    const { data, error } = await this.supabase
      .from('profiles')
      .select('id')
      .ilike('username', username)
      .maybeSingle();

    if (error || !data) return null;

    const { data: email } = await this.supabase
      .rpc('get_email_by_user_id', { user_id: data.id });

    return email || null;
  }

  async signIn(email: string, password: string) {
    return this.supabase.auth.signInWithPassword({ email, password });
  }

  async signInWithGoogle() {
    return this.supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/dashboard` },
    });
  }

  async resetPassword(email: string) {
    return this.supabase.auth.resetPasswordForEmail(email, {
      redirectTo: `${window.location.origin}/auth/reset`,
    });
  }

  private async loadProfile(userId: string) {
    const { data } = await this.supabase
      .from('profiles')
      .select('username')
      .eq('id', userId)
      .maybeSingle();           // maybeSingle — ne baca 406 ako nema reda
    if (data?.username) this.profileUsername.set(data.username);
  }

  async getProfile(): Promise<{ username: string } | null> {
    const user = this.currentUser();
    if (!user) return null;
    // Already loaded this session — return cached value, skip the network call
    const cached = this.profileUsername();
    if (cached) return { username: cached };
    const { data } = await this.supabase
      .from('profiles')
      .select('username')
      .eq('id', user.id)
      .maybeSingle();
    if (data?.username) this.profileUsername.set(data.username);
    return data;
  }

  async updateUsername(username: string): Promise<{ error: any }> {
    const user = this.currentUser();
    if (!user) return { error: 'Not logged in' };

    // UPDATE + .select() so we can tell if any row was actually changed.
    // Supabase returns no error AND empty array when WHERE matches 0 rows.
    const { data: updated, error: updateError } = await this.supabase
      .from('profiles')
      .update({ username })
      .eq('id', user.id)
      .select();

    if (updateError || !updated || updated.length === 0) {
      // Profile row doesn't exist yet — create it
      const { error: insertError } = await this.supabase
        .from('profiles')
        .insert({ id: user.id, username });
      if (insertError) return { error: insertError };
    }

    this.profileUsername.set(username);
    return { error: null };
  }

  async isUsernameTaken(username: string): Promise<boolean> {
    const user = this.currentUser();
    const { data } = await this.supabase
      .from('profiles')
      .select('id')
      .ilike('username', username)
      .neq('id', user?.id ?? '')
      .maybeSingle();
    return !!data;
  }

  async updatePassword(newPassword: string) {
    return this.supabase.auth.updateUser({ password: newPassword });
  }

  async signOut() {
    // Clear signals first so UI updates immediately
    this.currentUser.set(null);
    this.session.set(null);
    this.profileUsername.set('');

    // Clear Supabase storage to prevent stale lock on next login
    try {
      Object.keys(localStorage)
        .filter(k => k.startsWith('sb-'))
        .forEach(k => localStorage.removeItem(k));
    } catch { /* ignore */ }

    // Fire signOut in background — don't await (can hang with lock issues)
    this.supabase.auth.signOut().catch(() => {});

    this.router.navigate(['/']);
  }

  getSupabaseClient(): SupabaseClient {
    return this.supabase;
  }
}
