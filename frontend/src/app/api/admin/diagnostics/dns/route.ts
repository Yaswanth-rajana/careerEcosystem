import { NextResponse } from 'next/server';
import dns from 'dns';
import fs from 'fs/promises';
import os from 'os';
import { verifyCronAuthorization } from '@backend/auth/cronAuth';
import { db } from '@backend/db/client';

export const dynamic = 'force-dynamic';

function sanitizeErrorText(text: string): string {
  return text.replace(/mongodb(\+srv)?:\/\/[^@\s]+@/gi, 'mongodb$1://[REDACTED]@');
}

function extractMongoHosts(rawUrl?: string): {
  scheme: 'mongodb+srv' | 'mongodb' | 'unknown';
  hosts: string[];
} {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { scheme: 'unknown', hosts: [] };
  }

  const trimmed = rawUrl.trim();
  const schemeMatch = trimmed.match(/^(mongodb(?:\+srv)?):\/\//i);
  const scheme = schemeMatch
    ? (schemeMatch[1].toLowerCase() as 'mongodb+srv' | 'mongodb')
    : 'unknown';

  const withoutScheme = trimmed.replace(/^[a-zA-Z0-9+.-]+:\/\//, '');
  const withoutAuth = withoutScheme.includes('@')
    ? withoutScheme.slice(withoutScheme.indexOf('@') + 1)
    : withoutScheme;
  const authority = withoutAuth.split('/')[0].split('?')[0];

  const hosts = authority
    .split(',')
    .map((entry) => entry.trim().replace(/:\d+$/, ''))
    .filter((host) => /^[a-zA-Z0-9.-]+$/.test(host));

  return { scheme, hosts };
}

export async function GET(request: Request) {
  const auth = verifyCronAuthorization(request);
  if (!auth.authorized) {
    return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  }

  // 1. Runtime & OS metadata
  const runtime = {
    nodeVersion: process.version,
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
  };

  // 2. Read /etc/resolv.conf
  let resolvConf: {
    ok: boolean;
    lines?: Array<{ line: number; text: string }>;
    error?: string;
  };
  try {
    const content = await fs.readFile('/etc/resolv.conf', 'utf8');
    const lines = content.split(/\r?\n/).map((text, idx) => ({
      line: idx + 1,
      text,
    }));
    resolvConf = { ok: true, lines };
  } catch (err: any) {
    resolvConf = { ok: false, error: err?.message || 'Unable to read /etc/resolv.conf' };
  }

  // 3. Extract hostnames safely (no credentials, no db name, no query params)
  const { scheme, hosts } = extractMongoHosts(process.env.DATABASE_URL);

  // 4. Node.js dns.promises.lookup() for each host
  const dnsLookups = await Promise.all(
    hosts.map(async (host) => {
      try {
        const addresses = await dns.promises.lookup(host, { all: true });
        return { host, ok: true, addresses };
      } catch (err: any) {
        return {
          host,
          ok: false,
          code: err?.code || null,
          error: err?.message || 'Lookup failed',
        };
      }
    })
  );

  // 5. Node.js dns.promises.resolveSrv()
  const urlObj = new URL(request.url);
  const srvOverride = urlObj.searchParams.get('srvHost')?.trim();
  const validSrvOverride =
    srvOverride && /^[a-zA-Z0-9.-]+$/.test(srvOverride) ? srvOverride : null;

  const srvTargetHost = validSrvOverride || (scheme === 'mongodb+srv' ? hosts[0] : null);
  let srvResolution: {
    tested: boolean;
    record?: string;
    ok?: boolean;
    records?: dns.SrvRecord[];
    code?: string | null;
    error?: string;
    note?: string;
  };

  if (srvTargetHost) {
    const record = `_mongodb._tcp.${srvTargetHost}`;
    try {
      const records = await dns.promises.resolveSrv(record);
      srvResolution = { tested: true, record, ok: true, records };
    } catch (err: any) {
      srvResolution = {
        tested: true,
        record,
        ok: false,
        code: err?.code || null,
        error: err?.message || 'SRV resolution failed',
      };
    }
  } else {
    srvResolution = {
      tested: false,
      note: 'DATABASE_URL does not use mongodb+srv://; pass ?srvHost=<atlas-cluster-host> to test SRV resolution.',
    };
  }

  // 6. Prisma $connect() test
  let prismaConnect: {
    ok: boolean;
    pingOk?: boolean;
    name?: string | null;
    code?: string | null;
    error?: string;
  };
  try {
    await db.$connect();
    const pingRes: any = await db.$runCommandRaw({ ping: 1 });
    prismaConnect = { ok: true, pingOk: Boolean(pingRes?.ok === 1) };
  } catch (err: any) {
    prismaConnect = {
      ok: false,
      name: err?.name || null,
      code: err?.code || null,
      error: sanitizeErrorText(err?.message || 'Prisma $connect() failed'),
    };
  }

  return NextResponse.json({
    success: true,
    runtime,
    databaseUriScheme: scheme,
    hostCount: hosts.length,
    resolvConf,
    dnsLookups,
    srvResolution,
    prismaConnect,
  });
}
