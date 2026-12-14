import { createServerlessStore } from '../lib/serverless-store.mjs';
import { handleApiRequest } from '../lib/router.mjs';

const store = createServerlessStore();

export default async function handler(req, res) {
  return handleApiRequest(req, res, store);
}
