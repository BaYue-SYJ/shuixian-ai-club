import { bindings, defineConfig } from 'cf/config'
import * as entrypoint from './src/worker.ts' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'ai-resource-community',
    entrypoint,
    compatibilityDate: '2026-12-17',
    compatibilityFlags: ['nodejs_compat'],
    assets: { notFoundHandling: 'single-page-application', runWorkerFirst: ['/api/*', '/p/*', '/sitemap.xml', '/robots.txt'] },
    env: {
      DB: bindings.d1({ name: 'ai-resource-community', id: 'ec33fafa-5383-49ca-984a-98b54cd61abd' }),
      MEDIA: bindings.r2({ name: 'ai-resource-community-media' }),
      BETTER_AUTH_SECRET: bindings.secret(),
    },
    workersDev: true,
  },
})
