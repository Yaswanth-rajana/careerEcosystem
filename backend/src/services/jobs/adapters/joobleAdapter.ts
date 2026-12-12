import { JobProviderAdapter, RawJobPayload } from '../types';

/**
 * Jooble India API Adapter.
 * Remains dormant until valid JOOBLE_API_KEY credentials are provided.
 */
export class JoobleAdapter implements JobProviderAdapter {
  readonly providerId = 'JOOBLE';

  isConfigured(): boolean {
    const key = process.env.JOOBLE_API_KEY;
    return Boolean(key && key.trim().length > 0);
  }

  async fetchJobsForEmployer(boardToken: string, companyName: string): Promise<RawJobPayload[]> {
    if (!this.isConfigured()) {
      return [];
    }

    const apiKey = process.env.JOOBLE_API_KEY!;
    const url = `https://jooble.org/api/${apiKey}`;

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({
          keywords: companyName,
          location: 'India',
        }),
      });

      if (!response.ok) {
        throw new Error(`Jooble API returned HTTP ${response.status}`);
      }

      const data = await response.json();
      const jobs = Array.isArray(data?.jobs) ? data.jobs : [];

      return jobs.map((item: any) => ({
        externalId: String(item.id),
        source: 'JOOBLE',
        sourceBoardToken: boardToken,
        companyName: item.company || companyName,
        title: item.title,
        locationRaw: item.location || 'India',
        descriptionRaw: item.snippet || '',
        applyUrl: item.link,
        postedAt: item.updated ? new Date(item.updated) : new Date(),
        rawJson: item,
      }));
    } catch (err: any) {
      console.error('[JoobleAdapter] Error querying Jooble India API:', err.message);
      return [];
    }
  }
}
