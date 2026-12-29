import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * ZellDaddy Marketplace Load Test (k6)
 * Run against staging:
 *   BASE_URL=https://staging-api.zelldaddy.com/api/v1 k6 run tests/load/marketplace_load.js
 */
export const options = {
  stages: [
    { duration: '30s', target: 20 },
    { duration: '1m', target: 50 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<500', 'p(99)<1000'],
    http_req_failed: ['rate<0.01'],
  },
};

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000/api/v1';

export default function () {
  const health = http.get(`${BASE_URL}/health`);
  check(health, { 'health 200': (r) => r.status === 200 });

  const cats = http.get(`${BASE_URL}/categories`);
  check(cats, { 'categories 200': (r) => r.status === 200 });

  const home = http.get(`${BASE_URL}/listings/home?lat=10.0261&lng=76.3125&radiusKm=20&limit=12`);
  check(home, { 'home feed 200': (r) => r.status === 200 });

  const search = http.get(`${BASE_URL}/listings?q=iphone&limit=20&sort=newest`);
  check(search, { 'search 200': (r) => r.status === 200 });

  sleep(1);
}
