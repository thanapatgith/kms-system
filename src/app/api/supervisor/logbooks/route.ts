import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function getBangkokDateRange(range?: string | null, startDate?: string | null, endDate?: string | null) {
  const now = new Date();
  const bkkFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const todayStr = bkkFormatter.format(now);

  if (range === "today") {
    return {
      gte: new Date(`${todayStr}T00:00:00.000+07:00`),
      lte: new Date(`${todayStr}T23:59:59.999+07:00`),
    };
  }

  if (range === "7days") {
    const sevenDaysAgo = new Date(
      new Date(`${todayStr}T00:00:00.000+07:00`).getTime() - 6 * 24 * 60 * 60 * 1000
    );
    return {
      gte: sevenDaysAgo,
      lte: new Date(`${todayStr}T23:59:59.999+07:00`),
    };
  }

  if (startDate || endDate) {
    const filter: { gte?: Date; lte?: Date } = {};
    if (startDate) {
      filter.gte = new Date(`${startDate}T00:00:00.000+07:00`);
    }
    if (endDate) {
      filter.lte = new Date(`${endDate}T23:59:59.999+07:00`);
    }
    return filter;
  }

  return null;
}

// 1. ดึงรายงาน (GET) จาก incidentReport แบบแบ่งชุดทีละ 10 รายการ + กรองตามไซต์งาน
export async function GET(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ ok: false, error: "ไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") || "10", 10) || 10));
    const offsetParam = searchParams.get("offset");
    const skip = offsetParam !== null ? Math.max(0, parseInt(offsetParam, 10) || 0) : (page - 1) * limit;

    const statusParam = (searchParams.get("status") || "").trim().toUpperCase();
    const rangeParam = searchParams.get("range");
    const startDateParam = searchParams.get("startDate");
    const endDateParam = searchParams.get("endDate");
    const siteIdParam = (searchParams.get("siteId") || "").trim();

    const whereClause: any = {
      userId: { not: session.userId },
    };

    if (statusParam && statusParam !== "ALL") {
      whereClause.status = statusParam;
    }

    if (siteIdParam && siteIdParam !== "ALL") {
      whereClause.user = {
        siteId: siteIdParam,
      };
    }

    const dateRange = getBangkokDateRange(rangeParam, startDateParam, endDateParam);
    if (dateRange) {
      whereClause.createdAt = dateRange;
    }

    const [totalCount, reports, allSites] = await Promise.all([
      prisma.incidentReport.count({ where: whereClause }),
      prisma.incidentReport.findMany({
        where: whereClause,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.site.findMany(),
    ]);

    const siteMap = new Map(
      allSites.map((s: any) => [s.id, s.name || s.siteName || "-"])
    );

    const formattedSites = allSites
      .map((s: any) => ({
        id: s.id,
        name: s.name || s.siteName || "ไม่ระบุชื่อไซต์",
      }))
      .sort((a: any, b: any) => a.name.localeCompare(b.name, "th"));

    const userIds = Array.from(new Set(reports.map((r: any) => r.userId).filter(Boolean)));
    const users =
      userIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: userIds } },
            select: { id: true, name: true, employeeCode: true, siteId: true },
          })
        : [];

    const userMap = new Map(
      users.map((u: any) => [
        u.id,
        {
          name: u.name || u.employeeCode || "เจ้าหน้าที่",
          siteName: u.siteId ? siteMap.get(u.siteId) || "-" : "-",
        },
      ])
    );

    const formatted = reports.map((item: any) => {
      const userInfo: any = userMap.get(item.userId) || { name: "เจ้าหน้าที่ รปภ.", siteName: "-" };
      const createdDate = new Date(item.createdAt);

      return {
        id: item.id,
        employeeName: userInfo.name,
        siteName: userInfo.siteName,
        createdAt: item.createdAt,
        date: createdDate.toLocaleDateString("th-TH", {
          timeZone: "Asia/Bangkok",
          year: "numeric",
          month: "short",
          day: "numeric",
        }),
        time: createdDate.toLocaleTimeString("th-TH", {
          timeZone: "Asia/Bangkok",
          hour: "2-digit",
          minute: "2-digit",
        }),
        message: item.message,
        latitude: item.latitude,
        longitude: item.longitude,
        location:
          item.latitude && item.longitude
            ? `${item.latitude.toFixed(4)}, ${item.longitude.toFixed(4)}`
            : "-",
        images: item.images || [],
        status: item.status || "PENDING",
      };
    });

    const hasMore = skip + formatted.length < totalCount;

    return NextResponse.json({
      ok: true,
      reports: formatted,
      sites: formattedSites,
      page,
      limit,
      skip,
      totalCount,
      hasMore,
    });
  } catch (error: any) {
    console.error("Get supervisor logbooks error:", error);
    return NextResponse.json({ ok: false, error: error.message || "เกิดข้อผิดพลาด" }, { status: 500 });
  }
}

// 2. อัปเดตสถานะ (PUT) ไปที่ incidentReport ตาม ID ที่ส่งมา
export async function PUT(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ ok: false, error: "ไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    const body = await req.json();
    const { id, status } = body;

    if (!id) {
      return NextResponse.json({ ok: false, error: "ไม่พบรหัสรายงาน" }, { status: 400 });
    }

    const updated = await prisma.incidentReport.update({
      where: { id: String(id) },
      data: {
        status: status || "ACKNOWLEDGED",
      },
    });

    return NextResponse.json({ ok: true, message: "บันทึกการรับทราบสำเร็จ", data: updated });
  } catch (error: any) {
    console.error("Update incident report error:", error);
    return NextResponse.json({ ok: false, error: error.message || "เกิดข้อผิดพลาดในการอัปเดต" }, { status: 500 });
  }
}