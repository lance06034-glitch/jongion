// 평가 자료 폴더 (git에 올리지 않는다)
import { join } from 'node:path'

export const EVAL_DIR_PATH = process.env.JONGION_EVAL ?? join(import.meta.dirname, '..', '..', 'eval-data')
