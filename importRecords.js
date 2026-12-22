import { db } from 'sdk';
import { importBatch } from '../lib/import-records.js';

// Run explicitly with tgcloud run tasks/importRecords and a prepared batch.
export default async function (input) {
  const result = await importBatch(db, input);
  console.log(JSON.stringify(result));
  return result;
}
