/**
 * The improve-job-search API contract (design "API contract"): every example in
 * tests/fixtures/job-search-contract (byte copies of the change's contract/*.json; the Rust test
 * tests/job_search_contract.rs checks the copies) type-checks against the api.ts types. `tsc`
 * does the real work here; the runtime checks pin a few values and the new client methods.
 */
import { describe, expect, it } from 'vitest';
import { fakeFetch } from './fake-fetch';
import {
  api,
  ApiError,
  type FilterOptions,
  type JobPreferences,
  type JobSearchQuery,
  type JobSearchResult,
  type RefilterRequest,
  type RefilterResult,
  type RerankOfferRequest,
  type RerankOfferResult,
  type RerankRequest,
  type RerankResult,
  type SearchMoreRequest,
  type SearchMoreResult,
} from '../src/api';
import searchRequest from '../../tests/fixtures/job-search-contract/search-request.json';
import searchResponse from '../../tests/fixtures/job-search-contract/search-response.json';
import searchResponseEmpty from '../../tests/fixtures/job-search-contract/search-response-empty.json';
import refilterRequest from '../../tests/fixtures/job-search-contract/refilter-request.json';
import refilterResponse from '../../tests/fixtures/job-search-contract/refilter-response.json';
import rerankRequest from '../../tests/fixtures/job-search-contract/rerank-request.json';
import rerankResponse from '../../tests/fixtures/job-search-contract/rerank-response.json';
import rerankTimeout from '../../tests/fixtures/job-search-contract/rerank-response-timeout.json';
import rerankOffer from '../../tests/fixtures/job-search-contract/rerank-offer.json';
import moreError from '../../tests/fixtures/job-search-contract/search-more-error.json';
import { controlFor, filterField } from '../src/stages/jobs/filter-model';
import filterOptions from '../../tests/fixtures/job-search-contract/filter-options.json';
import preferences from '../../tests/fixtures/job-search-contract/preferences.json';
import searchMoreRequest from '../../tests/fixtures/job-search-contract/search-more-request.json';
import searchMoreResponse from '../../tests/fixtures/job-search-contract/search-more-response.json';

// Compile-time: each example is assignable to its type.
const sReq: JobSearchQuery = searchRequest;
const sRes: JobSearchResult = searchResponse;
const sEmpty: JobSearchResult = searchResponseEmpty;
const rfReq: RefilterRequest = refilterRequest;
const rfRes: RefilterResult = refilterResponse;
const rrReq: RerankRequest = rerankRequest;
const rrRes: RerankResult = rerankResponse;
const rrTimeout: RerankResult = rerankTimeout;
const offerReq: RerankOfferRequest = rerankOffer.request;
const offerRes: RerankOfferResult = rerankOffer.response;
const options: FilterOptions = filterOptions;
const prefs: JobPreferences = preferences;
const moreReq: SearchMoreRequest = searchMoreRequest;
const moreRes: SearchMoreResult = searchMoreResponse;

describe('job search contract', () => {
  it('reads the examples through the api.ts types', () => {
    expect(sReq.filters?.work_modes).toEqual(['remote', 'hybrid']);
    expect(sReq.rerank).toBe('auto');
    expect(sRes.rank_step?.will_run).toBe(true);
    expect(sRes.query?.groups[3]?.any[0]?.expanded).toContain('ui engineer');
    expect(sRes.results[0]?.also_on?.[0]?.source).toBe('remoteok');
    expect(sRes.results[1]?.eligibility?.verdict).toBe('check');
    expect(sRes.filtered?.[0]?.reasons[0]?.origin).toBe('preferences');
    expect(sRes.active_filters?.length).toBe(8);
    expect(sEmpty.did_you_mean?.[0]?.q).toBe('frontend react');
    expect(rfReq.filters.posted_within).toBe('any');
    expect(rfRes.unjudged_top).toBe(1);
    expect(rrReq.mode).toBe('before_show');
    expect(rrRes.reranked[0]?.fit).toBe('strong');
    expect(rrTimeout.fallback).toBe(true);
    expect(offerReq.answer).toBe('on');
    expect(offerRes.preferences.rerank?.enabled).toBe(true);
    expect(options.regions.some((r) => r.kind === 'group')).toBe(true);
    expect(prefs.work_regions).toEqual(['IN', 'APAC']);
    expect(moreReq.search_id).toBe('s3-18d2f0a1b2c');
    expect(moreRes.has_more).toBe(false);
    expect(sRes.has_more).toBe(true);
    expect(sRes.totals?.hidden).toBe(2);
  });

  it('has the new client methods', async () => {
    const ok = () => ({});
    const { calls } = fakeFetch({ 'POST /api/jobs/refilter': ok, 'POST /api/jobs/rerank/offer': ok, 'GET /api/jobs/filter-options': ok, 'POST /api/jobs/rerank': ok, 'POST /api/jobs/search/more': ok });
    await api.jobs.refilter({ search_id: 's1', filters: { posted_within: '7d' } });
    await api.jobs.rerankOffer({ answer: 'not_now' });
    await api.jobs.filterOptions();
    await api.jobs.rerank({ search_id: 's1', mode: 'before_show' });
    await api.jobs.searchMore({ search_id: 's1' });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['POST /api/jobs/refilter', 'POST /api/jobs/rerank/offer', 'GET /api/jobs/filter-options', 'POST /api/jobs/rerank', 'POST /api/jobs/search/more']);
    expect(calls[3]?.body).toEqual({ search_id: 's1', mode: 'before_show' });
  });

  it('a Load more 400 names a filter the HUD shows it at (Track D contract addition)', async () => {
    const { calls } = fakeFetch({ 'POST /api/jobs/search/more': () => ({ status: moreError.status, body: moreError.body }) });
    const e = await api.jobs.searchMore({ search_id: 's1' }).catch((x: unknown) => x as ApiError);
    expect(calls).toHaveLength(1);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(400);
    expect((e as ApiError).field).toBe('filters.seniority_min');
    expect(controlFor(filterField((e as ApiError).field) ?? '')).toBe('jobs-filter-seniority-min');
  });
});
