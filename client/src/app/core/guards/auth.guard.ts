import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../services/auth.service';

export const authGuard: CanActivateFn = async () => {
  const auth   = inject(AuthService);
  const router = inject(Router);

  // Wait for the initial session check to complete before deciding
  await auth.sessionReady;

  if (auth.isLoggedIn) return true;

  router.navigate(['/auth']);
  return false;
};
