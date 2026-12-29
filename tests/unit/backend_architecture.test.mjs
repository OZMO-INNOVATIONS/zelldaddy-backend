import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();

test('Render blueprint, Dockerfile, and NestJS Fastify entrypoint exist', () => {
  assert.ok(fs.existsSync(path.join(root, 'render.yaml')));
  assert.ok(fs.existsSync(path.join(root, 'Dockerfile')));
  assert.ok(fs.existsSync(path.join(root, 'src', 'main.ts')));
  assert.ok(fs.existsSync(path.join(root, 'src', 'app.module.ts')));

  const renderYaml = fs.readFileSync(path.join(root, 'render.yaml'), 'utf8');
  assert.ok(renderYaml.includes('/api/v1/health'));
  assert.ok(renderYaml.includes('DATABASE_URL'));
});

test('All required NestJS domain modules are implemented', () => {
  const modulesDir = path.join(root, 'src', 'modules');
  const required = [
    'health',
    'audit',
    'auth',
    'users',
    'categories',
    'settings',
    'listings',
    'location',
    'favorites',
    'follows',
    'payments',
    'chat',
    'offers',
    'notifications',
    'reports',
    'exchanges',
    'media',
    'admin',
    'super-admin',
  ];
  for (const mod of required) {
    assert.ok(fs.existsSync(path.join(modulesDir, mod, `${mod}.module.ts`)), `Missing module: ${mod}`);
  }
});

test('No hardcoded secrets in src/', () => {
  const scan = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(full);
      else if (entry.name.endsWith('.ts')) {
        const text = fs.readFileSync(full, 'utf8');
        assert.equal(/rzp_live_[A-Za-z0-9]+/.test(text), false, `Hardcoded Razorpay live key in ${full}`);
        assert.equal(/eyJhbGciOiJIUzI1NiIs/.test(text), false, `Hardcoded JWT in ${full}`);
      }
    }
  };
  scan(path.join(root, 'src'));
});

test('path-to-regexp is pinned to CommonJS-compatible 8.x override for Vercel', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.overrides?.['path-to-regexp'], '8.4.2');
  assert.equal(pkg.engines?.node, '22.x');
});
