import { Component, signal, computed, HostListener, inject, OnInit } from '@angular/core';
import { RouterLink, RouterLinkActive, Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../../core/services/auth.service';
import { FantasyTeamService } from '../../../core/services/fantasy-team.service';
import { ApiService } from '../../../core/services/api.service';

@Component({
  selector: 'app-navbar',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, RouterLinkActive],
  templateUrl: './navbar.component.html',
  styleUrl: './navbar.component.scss',
})
export class NavbarComponent implements OnInit {
  private auth    = inject(AuthService);
  private router  = inject(Router);
  private api     = inject(ApiService);
  private teamSvc = inject(FantasyTeamService);

  menuOpen     = signal(false);
  userDropdown = signal(false);

  // Account modal
  showProfileModal      = signal(false);
  profileUsername       = '';
  profileError          = signal('');
  profileLoading        = signal(false);
  profileSuccess        = signal(false);
  changePasswordLoading = signal(false);
  changePasswordSent    = signal(false);

  get userEmail(): string {
    return this.auth.currentUser()?.email ?? '';
  }

  get displayUsername(): string {
    const u = this.auth.currentUser();
    return this.auth.profileUsername()
      || u?.user_metadata?.['full_name']
      || u?.email?.split('@')[0]
      || 'Player';
  }

  get avatarLetter(): string {
    return this.displayUsername.charAt(0).toUpperCase();
  }

  hasTeam = computed(() => this.teamSvc.hasTeam() === true);

  ngOnInit() {
    this.teamSvc.ensureLoaded();
  }

  toggleMenu()        { this.menuOpen.update(v => !v); }
  toggleUserDropdown() { this.userDropdown.update(v => !v); }

  openProfile() {
    this.userDropdown.set(false);
    this.profileUsername = this.displayUsername;
    this.profileError.set('');
    this.profileSuccess.set(false);
    this.changePasswordSent.set(false);
    this.showProfileModal.set(true);
  }

  closeProfile() { this.showProfileModal.set(false); }

  async changePassword() {
    const email = this.userEmail;
    if (!email) return;
    this.changePasswordLoading.set(true);
    await this.auth.resetPassword(email);
    this.changePasswordLoading.set(false);
    this.changePasswordSent.set(true);
  }

  async saveProfile() {
    const val = this.profileUsername.trim();
    if (!val || val.length < 3) {
      this.profileError.set('Username must be at least 3 characters.'); return;
    }
    if (!/^[a-zA-Z0-9_]+$/.test(val)) {
      this.profileError.set('Only letters, numbers and underscores allowed.'); return;
    }
    this.profileLoading.set(true);
    this.profileError.set('');

    const taken = await this.auth.isUsernameTaken(val);
    if (taken) {
      this.profileError.set('Username is already taken.');
      this.profileLoading.set(false); return;
    }

    const { error } = await this.auth.updateUsername(val);
    if (error) {
      this.profileError.set('Failed to save. Try again.');
    } else {
      this.profileSuccess.set(true);
      setTimeout(() => this.showProfileModal.set(false), 1200);
    }
    this.profileLoading.set(false);
  }

  async signOut() {
    this.userDropdown.set(false);
    await this.auth.signOut();
  }

  @HostListener('document:click', ['$event'])
  onDocClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (!target.closest('.nav__user')) this.userDropdown.set(false);
    if (!target.closest('.profile-modal') && !target.closest('.dropdown__item')) {
      // don't close modal on outside click — user must use X button
    }
  }
}
