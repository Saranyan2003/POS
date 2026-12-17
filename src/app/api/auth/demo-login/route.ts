import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json(
    { error: "Demo accounts have been removed." },
    { status: 410 }
  );
}

export async function POST() {
  return NextResponse.json(
    { error: "Demo accounts have been removed. Please sign in with your credentials." },
    { status: 410 }
  );
}
