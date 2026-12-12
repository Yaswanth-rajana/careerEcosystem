import fs from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import { STORAGE_PROVIDER_TYPE } from './constants';
import { ToolError } from './errors';

export interface StorageMetadata {
  size: number;
  contentType?: string;
  updatedAt?: Date;
}

export interface PresignedUploadData {
  url: string;
  fields?: Record<string, string>;
  key: string;
  expiresInSeconds: number;
}

export interface StorageProvider {
  upload(key: string, data: Buffer, contentType?: string): Promise<string>;
  download(key: string): Promise<Buffer>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  getMetadata(key: string): Promise<StorageMetadata | null>;
  getSignedUploadUrl?(key: string, contentType: string, expiresInSeconds?: number): Promise<PresignedUploadData | null>;
  getSignedDownloadUrl?(key: string, expiresInSeconds?: number): Promise<string | null>;
}

export class StorageKeyGenerator {
  /**
   * Generates a secure, unpredictable private storage key for input files.
   */
  public static generateInputKey(jobId: string, extension: string): string {
    const randomHex = crypto.randomBytes(8).toString('hex');
    const safeExt = extension.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'bin';
    return `conversions/${jobId}/input_${randomHex}.${safeExt}`;
  }

  /**
   * Generates a secure, unpredictable private storage key for output PDF files.
   */
  public static generateOutputKey(jobId: string): string {
    const randomHex = crypto.randomBytes(8).toString('hex');
    return `conversions/${jobId}/output_${randomHex}.pdf`;
  }
}

export class LocalStorageProvider implements StorageProvider {
  private readonly baseDir: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir || path.join(os.tmpdir(), 'pathway-tools');
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  private resolvePath(key: string): string {
    // Prevent path traversal outside baseDir
    const safeKey = path.normalize(key).replace(/^(\.\.[\/\\])+/, '');
    const fullPath = path.join(this.baseDir, safeKey);
    if (!fullPath.startsWith(this.baseDir)) {
      throw new ToolError('STORAGE_ERROR', 'Invalid storage key');
    }
    return fullPath;
  }

  public async upload(key: string, data: Buffer, contentType?: string): Promise<string> {
    try {
      const filePath = this.resolvePath(key);
      const dir = path.dirname(filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      await fs.promises.writeFile(filePath, data);
      return key;
    } catch (err: any) {
      throw new ToolError('STORAGE_ERROR', `Failed to store file: ${err.message}`);
    }
  }

  public async download(key: string): Promise<Buffer> {
    try {
      const filePath = this.resolvePath(key);
      if (!fs.existsSync(filePath)) {
        throw new ToolError('STORAGE_ERROR', 'File not found in storage');
      }
      return await fs.promises.readFile(filePath);
    } catch (err: any) {
      if (err instanceof ToolError) throw err;
      throw new ToolError('STORAGE_ERROR', `Failed to read file from storage: ${err.message}`);
    }
  }

  public async exists(key: string): Promise<boolean> {
    try {
      const filePath = this.resolvePath(key);
      return fs.existsSync(filePath);
    } catch {
      return false;
    }
  }

  public async delete(key: string): Promise<void> {
    try {
      const filePath = this.resolvePath(key);
      if (fs.existsSync(filePath)) {
        await fs.promises.unlink(filePath);
        // Clean up parent directory if empty
        const dir = path.dirname(filePath);
        const files = await fs.promises.readdir(dir).catch(() => []);
        if (files.length === 0 && dir !== this.baseDir) {
          await fs.promises.rmdir(dir).catch(() => {});
        }
      }
    } catch {
      // Ignore errors on non-existent file deletion
    }
  }

  public async getMetadata(key: string): Promise<StorageMetadata | null> {
    try {
      const filePath = this.resolvePath(key);
      if (!fs.existsSync(filePath)) return null;
      const stat = await fs.promises.stat(filePath);
      return {
        size: stat.size,
        updatedAt: stat.mtime,
      };
    } catch {
      return null;
    }
  }
}

export interface R2StorageConfig {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function encodeObjectKeyPath(key: string): string {
  const normalized = key.replace(/^\/+/, '');
  if (!normalized || normalized.includes('..') || normalized.includes('\0')) {
    throw new ToolError('STORAGE_ERROR', 'Invalid storage key');
  }
  return normalized.split('/').map(encodeRfc3986).join('/');
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function deriveSigningKey(
  secretAccessKey: string,
  dateStamp: string,
  region: string,
  service: string = 's3'
): Buffer {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, 'aws4_request');
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString(); // YYYY-MM-DDTHH:mm:ss.sssZ
  const dateStamp = iso.slice(0, 10).replace(/-/g, '');
  const timeStamp = iso.slice(11, 19).replace(/:/g, '');
  return {
    amzDate: `${dateStamp}T${timeStamp}Z`,
    dateStamp,
  };
}

/**
 * Resolves Cloudflare R2 (S3-compatible) configuration from environment variables.
 * Never activates or throws unless object storage is explicitly requested or required.
 */
export function resolveR2ConfigFromEnv(): R2StorageConfig | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const explicitEndpoint = process.env.R2_ENDPOINT?.trim();
  const endpoint =
    explicitEndpoint || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const bucket = (
    process.env.R2_BUCKET_NAME ||
    process.env.R2_BUCKET ||
    process.env.S3_BUCKET ||
    ''
  ).trim();
  const accessKeyId = (process.env.R2_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (
    process.env.R2_SECRET_ACCESS_KEY ||
    process.env.AWS_SECRET_ACCESS_KEY ||
    ''
  ).trim();
  const region = (process.env.R2_REGION || 'auto').trim();

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return {
    endpoint: endpoint.replace(/\/+$/, ''),
    bucket,
    accessKeyId,
    secretAccessKey,
    region,
  };
}

/**
 * Durable Private Object Storage Provider for Cloudflare R2 (S3-compatible API).
 * Implements AWS Signature Version 4 request signing and presigned upload/download URLs
 * without external SDK dependencies.
 */
export class R2StorageProvider implements StorageProvider {
  private readonly config: R2StorageConfig;
  private readonly hostHeader: string;
  private readonly basePathPrefix: string;
  private readonly fetchFn: typeof fetch;
  private readonly nowFn: () => Date;

  constructor(
    config: R2StorageConfig,
    options?: { customFetch?: typeof fetch; nowFn?: () => Date }
  ) {
    const parsedEndpoint = new URL(config.endpoint);
    this.config = {
      ...config,
      endpoint: config.endpoint.replace(/\/+$/, ''),
      region: config.region || 'auto',
    };
    this.hostHeader = parsedEndpoint.host;
    this.basePathPrefix = parsedEndpoint.pathname.replace(/\/+$/, '');
    this.fetchFn = options?.customFetch || globalThis.fetch;
    this.nowFn = options?.nowFn || (() => new Date());
  }

  private buildObjectPaths(key: string): { canonicalUri: string; fullUrl: string } {
    const encodedKey = encodeObjectKeyPath(key);
    const encodedBucket = encodeRfc3986(this.config.bucket);
    const canonicalUri = `${this.basePathPrefix}/${encodedBucket}/${encodedKey}`;
    const origin = `${new URL(this.config.endpoint).protocol}//${this.hostHeader}`;
    return {
      canonicalUri,
      fullUrl: `${origin}${canonicalUri}`,
    };
  }

  private signHeaders(
    method: string,
    canonicalUri: string,
    payloadHash: string,
    contentType?: string
  ): Record<string, string> {
    const { amzDate, dateStamp } = formatAmzDate(this.nowFn());
    const region = this.config.region || 'auto';

    const headersToSign: Record<string, string> = {
      host: this.hostHeader,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) {
      headersToSign['content-type'] = contentType;
    }

    const sortedKeys = Object.keys(headersToSign).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headersToSign[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      '', // empty query string
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = deriveSigningKey(this.config.secretAccessKey, dateStamp, region, 's3');
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

    const authorization = `AWS4-HMAC-SHA256 Credential=${this.config.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const requestHeaders: Record<string, string> = {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      Authorization: authorization,
    };
    if (contentType) {
      requestHeaders['Content-Type'] = contentType;
    }

    return requestHeaders;
  }

  private createPresignedUrl(
    method: 'GET' | 'PUT',
    key: string,
    expiresInSeconds: number = 300,
    contentType?: string
  ): string {
    const boundedExpiry = Math.max(60, Math.min(3600, Math.floor(expiresInSeconds)));
    const { canonicalUri, fullUrl } = this.buildObjectPaths(key);
    const { amzDate, dateStamp } = formatAmzDate(this.nowFn());
    const region = this.config.region || 'auto';
    const scope = `${dateStamp}/${region}/s3/aws4_request`;

    const signedHeaderMap: Record<string, string> = {
      host: this.hostHeader,
    };
    if (method === 'PUT' && contentType) {
      signedHeaderMap['content-type'] = contentType;
    }

    const sortedHeaderKeys = Object.keys(signedHeaderMap).sort();
    const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${signedHeaderMap[k]}\n`).join('');
    const signedHeaders = sortedHeaderKeys.join(';');

    const queryParams: Record<string, string> = {
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${this.config.accessKeyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(boundedExpiry),
      'X-Amz-SignedHeaders': signedHeaders,
    };

    const canonicalQuery = Object.keys(queryParams)
      .sort()
      .map((k) => `${encodeRfc3986(k)}=${encodeRfc3986(queryParams[k])}`)
      .join('&');

    const canonicalRequest = [
      method,
      canonicalUri,
      canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      scope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = deriveSigningKey(this.config.secretAccessKey, dateStamp, region, 's3');
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

    return `${fullUrl}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  }

  public async upload(key: string, data: Buffer, contentType?: string): Promise<string> {
    const { canonicalUri, fullUrl } = this.buildObjectPaths(key);
    const resolvedContentType = contentType || 'application/octet-stream';
    const payloadHash = sha256Hex(data);
    const headers = this.signHeaders('PUT', canonicalUri, payloadHash, resolvedContentType);

    const response = await this.fetchFn(fullUrl, {
      method: 'PUT',
      headers,
      body: new Uint8Array(data),
    });

    if (!response.ok) {
      throw new ToolError('STORAGE_ERROR', `R2 upload failed with HTTP ${response.status}`);
    }

    return key.replace(/^\/+/, '');
  }

  public async download(key: string): Promise<Buffer> {
    const { canonicalUri, fullUrl } = this.buildObjectPaths(key);
    const payloadHash = sha256Hex('');
    const headers = this.signHeaders('GET', canonicalUri, payloadHash);

    const response = await this.fetchFn(fullUrl, {
      method: 'GET',
      headers,
    });

    if (!response.ok) {
      throw new ToolError('STORAGE_ERROR', `R2 download failed with HTTP ${response.status}`);
    }

    const arrayBuf = await response.arrayBuffer();
    return Buffer.from(arrayBuf);
  }

  public async exists(key: string): Promise<boolean> {
    const { canonicalUri, fullUrl } = this.buildObjectPaths(key);
    const payloadHash = sha256Hex('');
    const headers = this.signHeaders('HEAD', canonicalUri, payloadHash);

    const response = await this.fetchFn(fullUrl, {
      method: 'HEAD',
      headers,
    });

    if (response.status === 404) return false;
    if (!response.ok) {
      throw new ToolError('STORAGE_ERROR', `R2 exists check failed with HTTP ${response.status}`);
    }
    return true;
  }

  public async delete(key: string): Promise<void> {
    const { canonicalUri, fullUrl } = this.buildObjectPaths(key);
    const payloadHash = sha256Hex('');
    const headers = this.signHeaders('DELETE', canonicalUri, payloadHash);

    const response = await this.fetchFn(fullUrl, {
      method: 'DELETE',
      headers,
    });

    if (!response.ok && response.status !== 404 && response.status !== 204) {
      throw new ToolError('STORAGE_ERROR', `R2 delete failed with HTTP ${response.status}`);
    }
  }

  public async getMetadata(key: string): Promise<StorageMetadata | null> {
    const { canonicalUri, fullUrl } = this.buildObjectPaths(key);
    const payloadHash = sha256Hex('');
    const headers = this.signHeaders('HEAD', canonicalUri, payloadHash);

    const response = await this.fetchFn(fullUrl, {
      method: 'HEAD',
      headers,
    });

    if (response.status === 404) return null;
    if (!response.ok) {
      throw new ToolError('STORAGE_ERROR', `R2 metadata lookup failed with HTTP ${response.status}`);
    }

    const lenHeader = response.headers.get('content-length');
    const size = lenHeader ? parseInt(lenHeader, 10) : 0;
    const contentType = response.headers.get('content-type') || undefined;
    const lastModified = response.headers.get('last-modified');

    return {
      size: isNaN(size) ? 0 : size,
      contentType,
      updatedAt: lastModified ? new Date(lastModified) : undefined,
    };
  }

  public async getSignedUploadUrl(
    key: string,
    contentType: string,
    expiresInSeconds: number = 300
  ): Promise<PresignedUploadData> {
    const normalizedKey = key.replace(/^\/+/, '');
    const boundedExpiry = Math.max(60, Math.min(3600, Math.floor(expiresInSeconds)));
    const url = this.createPresignedUrl('PUT', normalizedKey, boundedExpiry, contentType);
    return {
      url,
      key: normalizedKey,
      expiresInSeconds: boundedExpiry,
    };
  }

  public async getSignedDownloadUrl(
    key: string,
    expiresInSeconds: number = 300
  ): Promise<string> {
    const boundedExpiry = Math.max(60, Math.min(3600, Math.floor(expiresInSeconds)));
    return this.createPresignedUrl('GET', key.replace(/^\/+/, ''), boundedExpiry);
  }
}

/**
 * Storage Provider Factory for local vs durable Cloudflare R2 private object storage.
 * Fails closed in production or when R2/object storage is explicitly selected without credentials.
 */
export class StorageFactory {
  private static instance: StorageProvider | null = null;

  public static getProvider(): StorageProvider {
    if (!this.instance) {
      const configuredType = (process.env.STORAGE_PROVIDER || STORAGE_PROVIDER_TYPE || 'local')
        .toLowerCase()
        .trim();
      const isProduction = process.env.NODE_ENV === 'production';

      if (isProduction) {
        if (configuredType !== 'r2') {
          throw new ToolError(
            'STORAGE_ERROR',
            `Cloudflare R2 storage (STORAGE_PROVIDER=r2) is strictly required in production (received "${configuredType || 'unset'}").`
          );
        }
        const r2Config = resolveR2ConfigFromEnv();
        if (!r2Config) {
          throw new ToolError(
            'STORAGE_ERROR',
            'Cloudflare R2 private object storage is required in production, but R2 credentials are missing.'
          );
        }
        this.instance = new R2StorageProvider(r2Config);
        return this.instance;
      }

      const wantsObjectStorage =
        configuredType === 'r2' || configuredType === 's3' || configuredType === 'object';

      if (wantsObjectStorage) {
        const r2Config = resolveR2ConfigFromEnv();
        if (!r2Config) {
          throw new ToolError(
            'STORAGE_ERROR',
            'Cloudflare R2 private object storage is selected, but R2 credentials are not configured.'
          );
        }
        this.instance = new R2StorageProvider(r2Config);
      } else {
        this.instance = new LocalStorageProvider();
      }
    }
    return this.instance;
  }

  public static setProvider(provider: StorageProvider | null): void {
    this.instance = provider;
  }
}
