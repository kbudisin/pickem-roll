import { Component, signal, inject, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';

@Component({
  selector:    'app-auth-reset',
  standalone:  true,
  imports:     [FormsModule],
  templateUrl: './auth-reset.component.html',
  styleUrl:    './auth-reset.component.scss',
})
export class AuthResetComponent implements OnInit {
  private auth = inject(AuthService);
  router       = inject(Router);

  password        = '';
  confirmPassword = '';
  showPass        = signal(false);
  loading         = signal(false);
  error           = signal('');
  success         = signal(false);
  invalidLink     = signal(false);

  ngOnInit() {
    // Supabase puts the recovery token in the URL hash as access_token when type=recovery.
    // The Supabase JS client picks it up automatically via onAuthStateChange (SIGNED_IN after recovery).
    // We just need to verify we arrived via a recovery link.
    const hash   = window.location.hash;
    const params = new URLSearchParams(hash.replace('#', '?'));
    const type   = params.get('type');

    if (type !== 'recovery' && !this.auth.session()) {
      // Give Supabase a moment to process the hash before declaring invalid
      setTimeout(() => {
        if (!this.auth.session()) this.invalidLink.set(true);
      }, 1500);
    }
  }

  async submit() {
    const pw = this.password.trim();

    if (pw.length < 6) {
      this.error.set('Password must be at least 6 characters.'); return;
    }
    if (pw !== this.confirmPassword.trim()) {
      this.error.set('Passwords do not match.'); return;
    }

    this.loading.set(true);
    this.error.set('');

    const { error } = await this.auth.updatePassword(pw);

    if (error) {
      this.error.set(error.message || 'Failed to update password. Try again.');
      this.loading.set(false);
    } else {
      this.success.set(true);
      setTimeout(() => this.router.navigate(['/dashboard']), 2000);
    }
  }
}
