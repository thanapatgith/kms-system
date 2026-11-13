import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { supabase } from "@/lib/supabase";

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ error: "ยังไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    // 1. ดึงข้อมูลโปรไฟล์จากตาราง users
    const { data: userProfile } = await supabase
      .from("users")
      .select("*")
      .eq("id", session.userId)
      .single();

    // ดึงวัน เดือน ปี ตามเวลาประเทศไทย (Asia/Bangkok)
    const now = new Date();
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Bangkok",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    const parts = formatter.formatToParts(now);
    const yearPart = parts.find(p => p.type === "year")?.value || String(now.getFullYear());
    const monthPart = parts.find(p => p.type === "month")?.value || String(now.getMonth() + 1).padStart(2, "0");
    const dayPart = parts.find(p => p.type === "day")?.value || String(now.getDate());

    const currentYear = Number(yearPart);
    const currentMonth = monthPart;
    const currentDay = Number(dayPart);
    const currentBillingPeriod = `${currentYear}-${currentMonth}`;

    // 2. ดึงข้อมูลเงินเดือนจากตาราง payrolls
    const { data: payroll } = await supabase
      .from("payrolls")
      .select("*")
      .eq("employee_code", userProfile?.employee_code?.trim())
      .or(`billing_period.eq.${currentBillingPeriod},billing_period.eq.2026-10,billing_period.eq.2026-09`)
      .order("created_at", { ascending: false })
      .maybeSingle();

    // นำ base_wage_8hrs และ ot_rate_4hrs มารวมกันเป็นเรทค่าจ้างรายวันจริง
    const baseWage = Number(payroll?.base_wage_8hrs) || Number((userProfile as any)?.base_wage_8hrs) || 0;
    const otRate = Number(payroll?.ot_rate_4hrs) || Number((userProfile as any)?.ot_rate_4hrs) || 0;
    const dailyWage = baseWage + otRate;
    
    let targetRound = 20;
    let isWindowOpen = false;

    // กำหนดรอบและเช็คช่วงวันเปิดให้ยื่นเรื่อง (รอบ 20 เปิด 11-17, รอบ 30 เปิด 21-27)
    if (currentDay >= 1 && currentDay <= 20) {
      targetRound = 20;
      isWindowOpen = (currentDay >= 11 && currentDay <= 17);
    } else {
      targetRound = 30; // รอบสิ้นเดือน
      isWindowOpen = (currentDay >= 21 && currentDay <= 27);
    }

    // 3. ดึงประวัติการกู้เฉพาะของเดือนปัจจุบัน
    const startOfMonth = new Date(Date.UTC(currentYear, Number(currentMonth) - 1, 1, 0, 0, 0)).toISOString();
    const { data: monthLoans } = await supabase
      .from("loan_requests")
      .select("*")
      .eq("user_id", session.userId)
      .gte("created_at", startOfMonth)
      .neq("status", "REJECTED");

    // คำนวณสิทธิ์ต่อรอบ 10 วัน (เช่น 520 * 10 * 0.85 = 4,420 บาท)
    const workedDaysPerRound = 10;
    const maxCreditPerRound = Math.floor((dailyWage * workedDaysPerRound) * 0.85);

    // ดึงประวัติการกู้เฉพาะของรอบปัจจุบัน (แยกตามรอบวันที่ 20 หรือ 30) เพื่อเช็คยอดกู้ในรอบนั้นๆ
    // รอบวันที่ 20 (ยื่น 11-17) / รอบวันที่ 30 (ยื่น 21-27)
    const currentRoundLoans = (monthLoans || []).filter(item => {
      const itemDate = new Date(item.created_at || item.createdAt);
      const d = itemDate.getDate();
      if (targetRound === 20) {
        return d >= 11 && d <= 17;
      } else {
        return d >= 21 && d <= 29;
      }
    });

    const totalBorrowedThisRound = currentRoundLoans.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
    const totalBorrowedThisMonth = (monthLoans || []).reduce((sum, item) => sum + (Number(item.amount) || 0), 0);

    // ⭐ คำนวณวงเงินคงเหลือต่อรอบ = สิทธิ์สูงสุดต่อรอบ - ยอดที่กู้ไปแล้วในรอบนี้
    const remainingCredit = Math.max(0, maxCreditPerRound - totalBorrowedThisRound);

    const netSalary = Number(payroll?.net_salary) || (dailyWage * 20);
    const totalDeductions = Number(payroll?.total_deductions) || 0;

    const { data: allLoans } = await supabase
      .from("loan_requests")
      .select("*")
      .eq("user_id", session.userId)
      .order("created_at", { ascending: false });

    return NextResponse.json({
      success: true,
      targetRound,
      isWindowOpen,
      workedDays: 10, 
      dailyWage,
      grossIncome: dailyWage * 10,
      netSalary,
      totalDeductions,
      maxCredit: maxCreditPerRound, // ⭐ ส่งค่าวงเงินกู้เต็มสิทธิ์ต่อรอบ 10 วัน (4,420 บาท)
      totalBorrowedThisMonth,
      remainingCredit, // ⭐ ยอดคงเหลือที่จำกัดไม่ให้เกินสิทธิ์ต่อรอบ (4,420 บาท)
      loans: allLoans || [],
    }, {
      status: 200,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      },
    });

  } catch (error: any) {
    console.error("Get loan error:", error);
    return NextResponse.json(
      { success: false, error: error.message || "เกิดข้อผิดพลาดในการดึงข้อมูล" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ success: false, error: "ยังไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    const body = await req.json();
    const { amount, reason } = body;

    const requestedAmount = Number(amount);
    if (!requestedAmount || requestedAmount <= 0) {
      return NextResponse.json({ success: false, error: "กรุณาระบุจำนวนเงินให้ถูกต้อง" }, { status: 400 });
    }

    const { error: insertError } = await supabase
      .from("loan_requests")
      .insert([
        {
          user_id: session.userId,
          amount: requestedAmount,
          reason: reason || "ไม่มีเหตุผลระบุ",
          status: "PENDING",
          created_at: new Date().toISOString(),
        }
      ]);

    if (insertError) {
      throw new Error(insertError.message);
    }

    return NextResponse.json({ success: true, message: "ยื่นคำขอสำเร็จ" }, { status: 200 });

  } catch (error: any) {
    console.error("Post loan error:", error);
    return NextResponse.json(
      { success: false, error: error.message || "เกิดข้อผิดพลาดในการบันทึกข้อมูล" },
      { status: 500 }
    );
  }
}