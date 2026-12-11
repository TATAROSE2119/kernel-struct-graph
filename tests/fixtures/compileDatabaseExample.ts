import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const localHeader = resolve('examples/compile_database/device_model.h');
// The quoted include in driver.c searches its own directory before -I../include.
export const deviceModelHeader = existsSync(localHeader) ? localHeader : resolve('examples/compile_database/include/device_model.h');
