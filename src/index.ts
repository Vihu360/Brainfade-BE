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
app.use('/users', users);
app.use('/me', me);
app.use('/squads', squads);
app.use(errorHandler);

const port = Number(process.env.API_PORT ?? 4000);
app.listen(port, () => console.log(`brainfade api on http://localhost:${port}`));
