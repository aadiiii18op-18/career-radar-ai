import { NextRequest, NextResponse } from "next/server";
import { handleOpportunityViewIncrement } from "@/lib/server/view-counter";

export const runtime = "nodejs";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const rawBody = await request.text();

  const result = await handleOpportunityViewIncrement({
    rawId: id,
    headers: request.headers,
    rawBody,
  });

  return NextResponse.json(result.body, {
    status: result.status,
    headers: result.headers,
  });
}
