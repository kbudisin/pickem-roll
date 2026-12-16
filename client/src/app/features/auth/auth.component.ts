import { Component, OnInit, OnDestroy, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, Validators, ReactiveFormsModule } from '@angular/forms';
import { Router, ActivatedRoute, RouterLink } from '@angular/router';
import { Subscription } from 'rxjs';
import { AuthService } from '../../core/services/auth.service';

type AuthTab = 'login' | 'register';

@Component({
  selector:    'app-auth',
  standalone:  true,
  imports:     [CommonModule, ReactiveFormsModule, RouterLink],
  templateUrl: './auth.component.html',
  styleUrl:    './auth.component.scss',
})
export class AuthComponent implements OnInit, OnDestroy {
  private subs = new Subscription();

  activeTab  = signal<AuthTab>('login');
  loading    = signal(false);
  errorMsg   = signal('');
  successMsg = signal('');
  showPass   = signal(false);
  forgotMode = signal(false);

  loginForm!:    FormGroup;
  registerForm!: FormGroup;
  forgotForm!:   FormGroup;

  constructor(
    private fb:     FormBuilder,
    private auth:   AuthService,
    private router: Router,
    private route:  ActivatedRoute,
  ) {}

  ngOnInit() {
    // Always build forms first so template bindings never get undefined
    this.buildForms();

    this.subs.add(
      this.route.queryParams.subscribe(p => {
        if (p['tab'] === 'register') this.activeTab.set('register');
      })
    );

    // Redirect after forms are ready
    if (this.auth.isLoggedIn) {
      this.router.navigateByUrl('/dashboard', { replaceUrl: true });
    }
  }

  ngOnDestroy() {
    this.subs.unsubscribe();
  }

  private buildForms() {
    this.loginForm = this.fb.group({
      email:    ['', [Validators.required, Validators.email]],
      password: ['', [Validators.required, Validators.minLength(6)]],
    });

    this.registerForm = this.fb.group(
      {
        email:           ['', [Validators.required, Validators.email]],
        password:        ['', [Validators.required, Validators.minLength(6)]],
        confirmPassword: ['', Validators.required],
      },
      { validators: this.passwordsMatch }
    );

    this.forgotForm = this.fb.group({
      email: ['', [Validators.required, Validators.email]],
    });
  }

  setTab(tab: AuthTab) {
    this.activeTab.set(tab);
    this.errorMsg.set('');
    this.successMsg.set('');
    this.forgotMode.set(false);
  }

  togglePass() { this.showPass.update(v => !v); }

  async onLogin() {
    if (this.loginForm.invalid) { this.loginForm.markAllAsTouched(); return; }
    this.loading.set(true);
    this.errorMsg.set('');

    // Safety net — if signIn hangs (NavigatorLock issue), unblock after 8s
    const timeout = setTimeout(() => {
      if (this.loading()) {
        this.loading.set(false);
        this.errorMsg.set('Request timed out — please try again.');
      }
    }, 8000);

    try {
      const { email, password } = this.loginForm.value;
      const { error } = await this.auth.signIn(email, password);
      if (error) {
        this.errorMsg.set(this.friendlyError(error.message));
      } else {
        await this.router.navigateByUrl('/dashboard', { replaceUrl: true });
      }
    } catch (err: any) {
      this.errorMsg.set(err?.message || 'Something went wrong. Try again.');
    } finally {
      clearTimeout(timeout);
      this.loading.set(false);
    }
  }

  async onRegister() {
    if (this.registerForm.invalid) { this.registerForm.markAllAsTouched(); return; }
    this.loading.set(true);
    this.errorMsg.set('');
    try {
      const { email, password } = this.registerForm.value;
      const { data, error } = await this.auth.signUp(email, password);
      if (error) {
        this.errorMsg.set(this.friendlyError(error.message));
      } else if (data?.user && (!data.user.identities || data.user.identities.length === 0)) {
        this.errorMsg.set('An account with this email already exists.');
      } else {
        this.successMsg.set('Check your email inbox for a confirmation link, then sign in.');
        this.setTab('login');
      }
    } catch (err: any) {
      this.errorMsg.set(err?.message || 'Something went wrong. Try again.');
    } finally {
      this.loading.set(false);
    }
  }

  async onGoogle() {
    this.loading.set(true);
    try {
      const { error } = await this.auth.signInWithGoogle();
      if (error) this.errorMsg.set(this.friendlyError(error.message));
    } catch (err: any) {
      this.errorMsg.set(err?.message || 'Google login failed.');
    } finally {
      this.loading.set(false);
    }
  }

  async onForgot() {
    if (this.forgotForm.invalid) { this.forgotForm.markAllAsTouched(); return; }
    this.loading.set(true);
    this.errorMsg.set('');
    try {
      const { error } = await this.auth.resetPassword(this.forgotForm.value.email);
      if (error) {
        this.errorMsg.set(this.friendlyError(error.message));
      } else {
        this.successMsg.set('Reset link sent! Check your email inbox.');
        this.forgotMode.set(false);
      }
    } catch (err: any) {
      this.errorMsg.set(err?.message || 'Something went wrong. Try again.');
    } finally {
      this.loading.set(false);
    }
  }

  isInvalid(form: FormGroup, name: string): boolean {
    const f = form.get(name);
    return !!(f?.invalid && f?.touched);
  }

  // Returns true when confirm password is touched AND passwords don't match
  passwordMismatch(): boolean {
    const confirmCtrl = this.registerForm.get('confirmPassword');
    return !!(
      confirmCtrl?.touched &&
      this.registerForm.hasError('passwordsMismatch')
    );
  }

  private passwordsMatch(group: FormGroup) {
    const pw  = group.get('password')?.value;
    const cpw = group.get('confirmPassword')?.value;
    return pw === cpw ? null : { passwordsMismatch: true };
  }

  private friendlyError(msg: string): string {
    if (msg.includes('Invalid login'))          return 'Invalid email or password.';
    if (msg.includes('already registered'))     return 'An account with this email already exists.';
    if (msg.includes('Password'))               return 'Password must be at least 6 characters.';
    if (msg.includes('Email not confirmed'))    return 'Please confirm your email first — check your inbox.';
    if (msg.includes('validate email'))         return 'Invalid email address — check for typos.';
    if (msg.includes('rate limit'))             return 'Too many attempts — wait a minute and try again.';
    if (msg.includes('email'))                  return 'Please check your email address and try again.';
    return msg;
  }
}
