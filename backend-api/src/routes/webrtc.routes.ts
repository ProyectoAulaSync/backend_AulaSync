import { Router } from 'express';
import { getIceServers } from '../config/iceServers';
import { authenticate, requireCompleteProfile } from '../middlewares/authenticate';

const router = Router();

router.get('/ice-servers', authenticate, requireCompleteProfile, (_req, res) => {
  res.set('Cache-Control', 'no-store').json({ iceServers: getIceServers() });
});

export default router;
