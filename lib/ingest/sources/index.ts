import type { SourceDef } from '../types'
import { anthropic } from './anthropic'
import { deepmind } from './deepmind'
import { hn } from './hn'
import { openai } from './openai'
import { techcrunch } from './techcrunch'

export const SOURCES: SourceDef[] = [hn, openai, deepmind, techcrunch, anthropic]
