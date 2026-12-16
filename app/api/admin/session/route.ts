import { NextRequest, NextResponse } from 'next/server';
import { isAdminConfigured, isAdminRequest } from '@/app/lib/admin-auth';

export const runtime = 'nodejs';

export async function GET(request: NextRequest) {
  return NextResponse.json({
    isAdmin: isAdminRequest(request),
    configured: isAdminConfigured(),
  });
}
