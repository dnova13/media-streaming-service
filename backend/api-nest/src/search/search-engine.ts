import { Injectable, Logger } from '@nestjs/common';
import { config } from '../config';

export type SearchIndex = 'videos' | 'channels';
export type SearchDoc = Record<string, unknown>;

export interface SearchResult {
  hits: SearchDoc[];
  total: number;
}

/**
 * 검색 엔진 추상화. 지금은 Meilisearch 구현만 있고,
 * 한국어 품질이 부족하면 OpenSearch + nori 구현으로 교체한다.
 */
export abstract class SearchEngine {
  abstract ensureIndexes(): Promise<void>;
  abstract upsert(index: SearchIndex, documents: SearchDoc[]): Promise<void>;
  abstract delete(index: SearchIndex, id: string): Promise<void>;
  abstract search(index: SearchIndex, query: string, limit: number, offset: number): Promise<SearchResult>;
}

const RANKING = ['words', 'typo', 'proximity', 'attribute', 'exactness'];
const SETTINGS: Record<SearchIndex, unknown> = {
  videos: {
    searchableAttributes: ['title', 'tags', 'channelName', 'description'],
    filterableAttributes: ['channelId', 'durationSec'],
    sortableAttributes: ['viewCount', 'publishedAt'],
    rankingRules: [...RANKING, 'viewCount:desc'],
  },
  channels: {
    searchableAttributes: ['name', 'handle', 'description'],
    sortableAttributes: ['subscriberCount'],
    rankingRules: [...RANKING, 'subscriberCount:desc'],
  },
};

@Injectable()
export class MeilisearchEngine extends SearchEngine {
  private readonly log = new Logger(MeilisearchEngine.name);

  async ensureIndexes(): Promise<void> {
    for (const [uid, settings] of Object.entries(SETTINGS)) {
      await this.request('POST', '/indexes', { uid, primaryKey: 'id' }); // 이미 있으면 Meilisearch가 작업만 실패 처리한다
      await this.request('PATCH', `/indexes/${uid}/settings`, settings);
    }
    this.log.log(`Meilisearch 인덱스 준비: ${Object.keys(SETTINGS)}`);
  }

  async upsert(index: SearchIndex, documents: SearchDoc[]): Promise<void> {
    if (documents.length) await this.request('POST', `/indexes/${index}/documents`, documents);
  }

  async delete(index: SearchIndex, id: string): Promise<void> {
    await this.request('DELETE', `/indexes/${index}/documents/${encodeURIComponent(id)}`);
  }

  async search(index: SearchIndex, q: string, limit: number, offset: number): Promise<SearchResult> {
    const res = (await this.request('POST', `/indexes/${index}/search`, { q, limit, offset })) as { hits: SearchDoc[]; estimatedTotalHits?: number };
    return { hits: res.hits, total: res.estimatedTotalHits ?? res.hits.length };
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const res = await fetch(config.search.url + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(config.search.apiKey ? { Authorization: `Bearer ${config.search.apiKey}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Meilisearch ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.json();
  }
}
