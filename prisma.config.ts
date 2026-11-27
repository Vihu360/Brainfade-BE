import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env['DATABASE_URL'],
    // `prisma migrate dev` diffs against a throwaway DB; prisma dev provides one on its own port
    shadowDatabaseUrl: process.env['SHADOW_DATABASE_URL'],
  },
});
