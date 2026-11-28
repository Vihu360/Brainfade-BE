import { fileURLToPath } from 'node:url';

import express from 'express';

import { prisma } from './db.js';
import { errorHandler } from './http.js';
import { squads } from './routes/squads.js';
import { me, users } from './routes/users.js';

const app = express();
app.use(express.json({ limit: '100kb' }));

app.get('/health', async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ ok: true });
});
// the app's privacy policy (linked from the Play Store listing)
const privacyPage = fileURLToPath(new URL('../public/privacy.html', import.meta.url));
app.get('/privacy', (_req, res) => res.sendFile(privacyPage));
app.use('/users', users);
app.use('/me', me);
app.use('/squads', squads);
app.use(errorHandler);

const port = Number(process.env.API_PORT ?? 4000);
app.listen(port, () => console.log(`brainfade api on http://localhost:${port}`));
