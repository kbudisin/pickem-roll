import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { FantasyTeamService } from '../services/fantasy-team.service';

export const teamGuard: CanActivateFn = async () => {
  const teamService = inject(FantasyTeamService);
  const router      = inject(Router);

  const hasTeam = await teamService.ensureLoaded();

  if (hasTeam) return true;

  router.navigate(['/create-team']);
  return false;
};
