import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import bcrypt from "bcryptjs";

export const dynamic = "force-dynamic";

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function GET(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ ok: false, error: "ไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    const employees = await prisma.user.findMany({
      where: { role: "EMPLOYEE" },
      include: { site: true },
      orderBy: { createdAt: "desc" },
    });

    const sites = await prisma.site.findMany({
      orderBy: { siteName: "asc" },
    });

    const employeeCodes = employees.map((e: any) => e.employeeCode).filter(Boolean);

    let payrollMap = new Map<string, any>();
    let userBankByIdMap = new Map<string, any>();
    let userBankByCodeMap = new Map<string, any>();

    if (employeeCodes.length > 0) {
      const { data: payrolls } = await supabaseAdmin
        .from("payrolls")
        .select("employee_code, wage, overtime_pay, daily_wage")
        .in("employee_code", employeeCodes);

      if (payrolls) {
        payrolls.forEach((p: any) => {
          if (p.employee_code) {
            payrollMap.set(String(p.employee_code).trim(), p);
          }
        });
      }
    }

    // ดึงข้อมูลบัญชีธนาคารจากตาราง users โดยตรง (ดึงเฉพาะคอลัมน์ที่มีอยู่จริงก่อน)
    const { data: supabaseUsers } = await supabaseAdmin
      .from("users")
      .select("id, employee_code, bank_name, bank_account");

    if (supabaseUsers) {
      supabaseUsers.forEach((u: any) => {
        if (u.id) {
          userBankByIdMap.set(String(u.id), u);
        }
        if (u.employee_code) {
          userBankByCodeMap.set(String(u.employee_code).trim(), u);
        }
      });
    }

    const formattedEmployees = employees.map((emp: any) => {
      let baseWage8Hrs = 400;
      let otRate4Hrs = 120;

      const cleanCode = emp.employeeCode ? String(emp.employeeCode).trim() : "";
      const pData = cleanCode ? payrollMap.get(cleanCode) : null;
      if (pData) {
        baseWage8Hrs = Number(pData.wage) || 400;
        const rawOt =
          pData.overtime_pay !== null && pData.overtime_pay !== undefined
            ? Number(pData.overtime_pay)
            : 30;
        otRate4Hrs = rawOt < 60 ? rawOt * 4 : rawOt;
      }

      const bData =
        userBankByIdMap.get(String(emp.id)) ||
        (cleanCode ? userBankByCodeMap.get(cleanCode) : null);

      const bankName = bData?.bank_name || "";
      const bankAccount = bData?.bank_account || "";
      const bankAccountName = bData?.bank_account_name || "";

      const totalDailyRate = baseWage8Hrs + otRate4Hrs;

      return {
        ...emp,
        dailyRate: totalDailyRate,
        baseWage8Hrs,
        otRate4Hrs,
        bankName,
        bankAccount,
        bankAccountName,
      };
    });

    return NextResponse.json({ ok: true, employees: formattedEmployees, sites });
  } catch (error: any) {
    console.error("Get employees error:", error);
    return NextResponse.json({ ok: false, error: error.message || "เกิดข้อผิดพลาด" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ ok: false, error: "ไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    const body = await req.json();
    const {
      name,
      employeeCode,
      phone,
      baseWage8Hrs,
      otWage4Hrs,
      siteId,
      bankAccountName,
      bankAccount,
      bankName,
    } = body;

    if (!name || !employeeCode) {
      return NextResponse.json({ ok: false, error: "กรุณากรอกชื่อและรหัสพนักงาน" }, { status: 400 });
    }

    const hashedPassword = await bcrypt.hash("password123", 10);
    const cleanCode = String(employeeCode).trim();

    const parsedBase = parseFloat(baseWage8Hrs);
    const parsedOtTotal = parseFloat(otWage4Hrs);
    const wageVal = !isNaN(parsedBase) ? parsedBase : 400;
    const otTotalVal = !isNaN(parsedOtTotal) ? parsedOtTotal : 120;
    const otPerHour = otTotalVal / 4;

    const newEmployee = await prisma.user.create({
      data: {
        name,
        employeeCode: cleanCode,
        username: cleanCode,
        passwordHash: hashedPassword,
        phone: phone || null,
        siteId: siteId || null,
        role: "EMPLOYEE",
      },
    });

    await supabaseAdmin
      .from("users")
      .update({
        bank_name: bankName ? String(bankName).trim() : null,
        bank_account: bankAccount ? String(bankAccount).trim() : null,
      })
      .eq("employee_code", cleanCode);

    await supabaseAdmin
      .from("payrolls")
      .upsert(
        {
          employee_code: cleanCode,
          wage: wageVal,
          overtime_pay: otPerHour,
          daily_wage: wageVal + otTotalVal,
        },
        { onConflict: "employee_code" }
      );

    return NextResponse.json({ ok: true, message: "เพิ่มพนักงานสำเร็จ", data: newEmployee });
  } catch (error: any) {
    console.error("Create employee error:", error);
    return NextResponse.json({ ok: false, error: error.message || "รหัสพนักงานนี้อาจมีในระบบแล้ว" }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ ok: false, error: "ไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    const body = await req.json();
    const {
      id,
      name,
      phone,
      baseWage8Hrs,
      otWage4Hrs,
      siteId,
      bankAccountName,
      bankAccount,
      bankName,
    } = body;

    if (!id) {
      return NextResponse.json({ ok: false, error: "ไม่พบรหัสพนักงาน" }, { status: 400 });
    }

    const targetUser = await prisma.user.findUnique({ where: { id: String(id) } });

    const updated = await prisma.user.update({
      where: { id: String(id) },
      data: {
        ...(name && { name }),
        ...(phone !== undefined && { phone }),
        ...(siteId !== undefined && { siteId: siteId === "" ? null : siteId }),
      },
    });

    const cleanCode = targetUser?.employeeCode ? String(targetUser.employeeCode).trim() : "";

    if (bankName !== undefined || bankAccount !== undefined || bankAccountName !== undefined) {
      const bankPayload: Record<string, any> = {};
      if (bankName !== undefined) bankPayload.bank_name = bankName ? String(bankName).trim() : null;
      if (bankAccount !== undefined) bankPayload.bank_account = bankAccount ? String(bankAccount).trim() : null;

      const { data: updatedById } = await supabaseAdmin
        .from("users")
        .update(bankPayload)
        .eq("id", String(id))
        .select("id");

      if ((!updatedById || updatedById.length === 0) && cleanCode) {
        await supabaseAdmin
          .from("users")
          .update(bankPayload)
          .eq("employee_code", cleanCode);
      }
    }

    if (baseWage8Hrs !== undefined && otWage4Hrs !== undefined && cleanCode) {
      const parsedBase = parseFloat(baseWage8Hrs);
      const parsedOtTotal = parseFloat(otWage4Hrs);

      const wageVal = !isNaN(parsedBase) ? parsedBase : 400;
      const otTotalVal = !isNaN(parsedOtTotal) ? parsedOtTotal : 0;
      const otPerHour = otTotalVal / 4;

      const { data: existingPayroll } = await supabaseAdmin
        .from("payrolls")
        .select("employee_code")
        .eq("employee_code", cleanCode)
        .maybeSingle();

      if (existingPayroll) {
        await supabaseAdmin
          .from("payrolls")
          .update({
            wage: wageVal,
            overtime_pay: otPerHour,
            daily_wage: wageVal + otTotalVal,
          })
          .eq("employee_code", cleanCode);
      } else {
        await supabaseAdmin
          .from("payrolls")
          .insert({
            employee_code: cleanCode,
            wage: wageVal,
            overtime_pay: otPerHour,
            daily_wage: wageVal + otTotalVal,
          });
      }
    }

    return NextResponse.json({ ok: true, message: "อัปเดตข้อมูลสำเร็จ", data: updated });
  } catch (error: any) {
    console.error("Update employee error:", error);
    return NextResponse.json({ ok: false, error: error.message || "เกิดข้อผิดพลาดในการอัปเดต" }, { status: 500 });
  }
}

export async function PATCH(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ ok: false, error: "ไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    const body = await req.json();
    const { id } = body;

    if (!id) {
      return NextResponse.json({ ok: false, error: "ไม่พบรหัสพนักงาน" }, { status: 400 });
    }

    const hashedPassword = await bcrypt.hash("password123", 10);

    await prisma.user.update({
      where: { id: String(id) },
      data: { passwordHash: hashedPassword },
    });

    return NextResponse.json({ ok: true, message: "รีเซ็ตรหัสผ่านสำเร็จ" });
  } catch (error: any) {
    console.error("Reset password error:", error);
    return NextResponse.json({ ok: false, error: error.message || "เกิดข้อผิดพลาดในการรีเซ็ตรหัสผ่าน" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await getSession();
    if (!session || !session.userId) {
      return NextResponse.json({ ok: false, error: "ไม่ได้เข้าสู่ระบบ" }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (!id) {
      return NextResponse.json({ ok: false, error: "ไม่พบรหัสพนักงานที่ต้องการลบ" }, { status: 400 });
    }

    const targetUser = await prisma.user.findUnique({ where: { id: String(id) } });
    if (!targetUser) {
      return NextResponse.json({ ok: false, error: "ไม่พบข้อมูลพนักงานในระบบ" }, { status: 404 });
    }

    if (targetUser.employeeCode) {
      await supabaseAdmin
        .from("payrolls")
        .delete()
        .eq("employee_code", String(targetUser.employeeCode).trim());
    }

    await prisma.user.delete({
      where: { id: String(id) },
    });

    return NextResponse.json({ ok: true, message: "ลบพนักงานสำเร็จ" });
  } catch (error: any) {
    console.error("Delete employee error:", error);
    return NextResponse.json({ ok: false, error: error.message || "เกิดข้อผิดพลาดในการลบ" }, { status: 500 });
  }
}