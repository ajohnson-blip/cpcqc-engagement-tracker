/**
 * Program years: which are open, and closing them out.
 *
 *   GET  /program-years                       any signed-in user (portal and staff screens)
 *   GET  /staff/program-years/:year/closeout  staff: open tasks left in the year
 *   POST /staff/program-years/:year/close     admin: make the year's results final
 *   POST /staff/program-years/:year/reopen    admin
 */
import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin, requireAuth, requireStaff } from '@/middleware/auth.js';
import {
  closeProgramYear,
  getCloseoutSummary,
  getProgramYearState,
  reopenProgramYear,
} from './program-years.service.js';

const Year = z.coerce.number().int().min(2020).max(2100);

export const programYearsRoutes = Router();
programYearsRoutes.get('/', requireAuth, async (_req, res) => {
  res.json(await getProgramYearState());
});

export const staffProgramYearsRoutes = Router();
staffProgramYearsRoutes.get('/:year/closeout', requireAuth, requireStaff, async (req, res) => {
  res.json(await getCloseoutSummary(Year.parse(req.params.year)));
});
staffProgramYearsRoutes.post('/:year/close', requireAuth, requireAdmin, async (req, res) => {
  const year = Year.parse(req.params.year);
  await closeProgramYear(year, { userId: req.auth!.userId, role: req.auth!.role });
  res.json(await getCloseoutSummary(year));
});
staffProgramYearsRoutes.post('/:year/reopen', requireAuth, requireAdmin, async (req, res) => {
  const year = Year.parse(req.params.year);
  await reopenProgramYear(year, { userId: req.auth!.userId, role: req.auth!.role });
  res.json(await getCloseoutSummary(year));
});
