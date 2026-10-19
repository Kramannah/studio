'use client';

import { useState, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { 
    format, 
    startOfMonth, 
    endOfMonth, 
    parseISO, 
    subDays,
    addDays,
    isValid,
    subMonths,
    isSameMonth
} from "date-fns";
import { 
    Loader2, 
    FileSpreadsheet,
    Trophy,
    CheckCircle2,
    Info,
    Users,
    Activity
} from "lucide-react";
import { collection, query, where, getDocs, limit } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { parseAnyDate, isSimilarString } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { CoverageEntry, NonCallDay, UserProfile, Plan, Doctor } from "@/lib/types";
import * as XLSX from 'xlsx';
import { useToast } from "@/hooks/use-toast";
import { MANAGER_TEAMS } from "@/lib/admins";
import { managers } from "@/lib/managers";
import { USER_DATA_MAP } from "@/lib/user-data";

export function CallPerformanceSummary({ 
    userProfiles 
}: { 
    userProfiles: Record<string, UserProfile>, 
    currentUserId?: string,
    isSuperAdmin: boolean 
}) {
    const [selectedMonth, setSelectedMonth] = useState(() => format(new Date(), 'yyyy-MM'));
    const [selectedManagerId, setSelectedManagerId] = useState<string>("");
    const [loading, setLoading] = useState(false);
    const { toast } = useToast();

    const months = useMemo(() => {
        const list = [];
        const currentYear = new Date().getFullYear();
        for (let i = -6; i <= 3; i++) {
            const date = new Date(currentYear, new Date().getMonth() + i, 1);
            list.push({
                value: format(date, 'yyyy-MM'),
                label: format(date, 'MMMM yyyy')
            });
        }
        return list;
    }, []);

    const handleGenerateReport = async () => {
        if (!db || !selectedManagerId) {
            toast({ variant: "destructive", title: "Selection Required", description: "Please select a territory first." });
            return;
        }
        setLoading(true);
        
        try {
            const refDate = parseISO(selectedMonth + "-01");
            const monthStart = startOfMonth(refDate);
            const monthEnd = endOfMonth(refDate);

            // Audit Range: Current month and 2 preceding months
            const trendMonths = [
                subMonths(refDate, 2),
                subMonths(refDate, 1),
                refDate
            ];

            const queryStart = subDays(startOfMonth(trendMonths[0]), 1).toISOString();
            const queryEnd = addDays(monthEnd, 1).toISOString();

            // Determine Target Users
            const allPmrIds = new Set<string>();
            if (selectedManagerId === "all") {
                Object.values(MANAGER_TEAMS).forEach(team => team.forEach(id => allPmrIds.add(id)));
                Object.values(userProfiles).forEach(p => {
                    if (p.managerId && p.managerId !== 'none') allPmrIds.add(p.userId);
                });
            } else {
                const teamIds = MANAGER_TEAMS[selectedManagerId] || [];
                const dynamicIds = Object.values(userProfiles)
                    .filter(p => p.managerId === selectedManagerId)
                    .map(p => p.userId);
                teamIds.forEach(id => allPmrIds.add(id));
                dynamicIds.forEach(id => allPmrIds.add(id));
            }

            const targetUserIds = Array.from(allPmrIds);
            if (targetUserIds.length === 0) {
                toast({ variant: "destructive", title: "No PMRs Found", description: "No representatives assigned to the selected territory." });
                setLoading(false);
                return;
            }

            const performanceRows: any[] = [];
            const trendRows: any[] = [];
            const specialtyRows: any[] = [];

            const normalizeStr = (s?: string) => (s ?? "").toLowerCase().trim().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ');

            // BALANCED BATCHING: Process 5 users at a time to maximize performance while keeping memory stable
            const CHUNK_SIZE = 5;
            for (let i = 0; i < targetUserIds.length; i += CHUNK_SIZE) {
                const chunk = targetUserIds.slice(i, i + CHUNK_SIZE);
                
                await Promise.all(chunk.map(async (uid) => {
                    const profile = userProfiles[uid];
                    const meta = USER_DATA_MAP[uid];
                    const pmrName = profile ? `${profile.lastName}, ${profile.firstName}` : meta ? `${meta.lastName}, ${meta.firstName}` : "Unknown User";
                    const pmrCode = profile?.code || meta?.code || "PMR";

                    let pmrManagerName = "Unassigned";
                    const mId = profile?.managerId || Object.keys(MANAGER_TEAMS).find(m => (MANAGER_TEAMS[m] || []).includes(uid));
                    const hManager = managers.find(m => m.uid === mId);
                    pmrManagerName = hManager ? hManager.name : (mId || "DSM Assigned");

                    // Fetch data for this specific user
                    const [entriesSnap, ncdSnap, plansSnap, doctorsSnap] = await Promise.all([
                        getDocs(query(
                            collection(db!, "coverageEntries"), 
                            where("userId", "==", uid),
                            where("coverageDate", ">=", queryStart), 
                            where("coverageDate", "<=", queryEnd), 
                            limit(3000)
                        )),
                        getDocs(query(
                            collection(db!, "nonCallDays"), 
                            where("userId", "==", uid),
                            where("date", ">=", queryStart), 
                            where("date", "<=", queryEnd), 
                            limit(500)
                        )),
                        getDocs(query(
                            collection(db!, "plans"), 
                            where("userId", "==", uid),
                            where("plannedDate", ">=", queryStart), 
                            where("plannedDate", "<=", queryEnd), 
                            limit(3000)
                        )),
                        getDocs(query(collection(db!, "doctors"), where("userId", "==", uid), limit(1500)))
                    ]);

                    const uEntriesAll = entriesSnap.docs.map(d => d.data() as CoverageEntry);
                    const uNCDsAll = ncdSnap.docs.map(d => d.data() as NonCallDay);
                    const uPlansAll = plansSnap.docs.map(d => d.data() as Plan);
                    const uDoctors = doctorsSnap.docs.map(d => ({ id: d.id, ...d.data() } as Doctor));

                    const normalizedMaster = uDoctors.map(d => ({
                        ...d,
                        fullName: `${d.firstName || ""} ${d.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' '),
                        normalizedSpec: normalizeStr(d.specialty),
                        normalizedClinic: normalizeStr(d.clinic)
                    }));

                    // --- 1. PROCESS PERFORMANCE SHEET (Selected Month) ---
                    const uEntries = uEntriesAll.filter(e => {
                        const d = parseAnyDate(e.coverageDate || e.submittedAt);
                        return d && d >= monthStart && d <= monthEnd;
                    });
                    
                    const uNCDs = uNCDsAll.filter(n => {
                        const d = parseAnyDate(n.date);
                        return d && d >= monthStart && d <= monthEnd;
                    });

                    const uPlans = uPlansAll.filter(p => {
                        const d = parseAnyDate(p.plannedDate);
                        return d && d >= monthStart && d <= monthEnd;
                    });

                    const planLookup = new Map<string, string>();
                    uPlans.forEach(p => {
                        const d = parseAnyDate(p.plannedDate);
                        if (d && isValid(d)) {
                            const key = `${format(d, 'yyyy-MM-dd')}|${(p.doctorFirstName || "").toLowerCase().trim()}|${(p.doctorLastName || "").toLowerCase().trim()}`;
                            if (!planLookup.has(key) || p.callType === 'planned') {
                                planLookup.set(key, p.callType || 'planned');
                            }
                        }
                    });

                    const uNcdMap = new Map<string, string>();
                    uNCDs.forEach(n => {
                        if (n.status === 'approved' && n.date) {
                            const d = parseAnyDate(n.date);
                            if (d && isValid(d)) uNcdMap.set(format(d, 'yyyy-MM-dd'), n.dayType);
                        }
                    });

                    const daysWithCalls = new Set<string>();
                    let plannedCalls = 0;
                    let unplannedCalls = 0;
                    const specialtyCountMap: Record<string, number> = {};

                    const visitTrackingMap = new Map<string, number>(); 
                    normalizedMaster.forEach(d => visitTrackingMap.set(d.id, 0));

                    uEntries.forEach(e => {
                        const d = parseAnyDate(e.coverageDate || e.submittedAt);
                        if (d && isValid(d)) {
                            const dateStr = format(d, 'yyyy-MM-dd');
                            daysWithCalls.add(dateStr);
                            
                            const entryName = `${e.firstName || ""} ${e.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                            const matchKey = `${dateStr}|${entryName}`;
                            
                            const matchingPlanType = planLookup.get(matchKey);
                            if (matchingPlanType === 'planned') plannedCalls++;
                            else unplannedCalls++;

                            const spec = (e.specialty || "Unspecified").trim();
                            specialtyCountMap[spec] = (specialtyCountMap[spec] || 0) + 1;

                            const entrySpec = normalizeStr(e.specialty);
                            const entryClinic = normalizeStr(e.clinic);
                            
                            let matchedDoctorId = normalizedMaster.find(m => 
                                m.fullName === entryName && m.normalizedSpec === entrySpec && m.normalizedClinic === entryClinic
                            )?.id || normalizedMaster.find(m => m.fullName === entryName)?.id || 
                            normalizedMaster.find(m => isSimilarString(m.fullName, entryName, 0.85))?.id;

                            if (matchedDoctorId) {
                                visitTrackingMap.set(matchedDoctorId, (visitTrackingMap.get(matchedDoctorId) || 0) + 1);
                            }
                        }
                    });

                    let activeDaysCount = 0;
                    daysWithCalls.forEach(dateStr => {
                        const leaveType = uNcdMap.get(dateStr);
                        if (leaveType === 'wholeday') activeDaysCount += 0;
                        else if (leaveType === 'halfday-am' || leaveType === 'halfday-pm') activeDaysCount += 0.5;
                        else activeDaysCount += 1.0;
                    });

                    const highFreqAchievedCount = Array.from(visitTrackingMap.values()).filter(count => count >= 4).length;
                    const uniqueDoctorsVisited = Array.from(visitTrackingMap.values()).filter(count => count > 0).length;

                    performanceRows.push({
                        "District Manager": pmrManagerName,
                        "Employee Code": pmrCode,
                        "Representative": pmrName,
                        "Planned Calls": plannedCalls,
                        "Unplanned Calls": unplannedCalls,
                        "Total Call Rate": uEntries.length,
                        "Call Concentration (4X)": highFreqAchievedCount,
                        "Call Reach": uniqueDoctorsVisited,
                        "Active days": activeDaysCount
                    });

                    // --- 2. PROCESS TREND SHEET ---
                    trendMonths.forEach(m => {
                        const count = uEntriesAll.filter(e => {
                            const d = parseAnyDate(e.coverageDate || e.submittedAt);
                            return d && isValid(d) && isSameMonth(d, m);
                        }).length;

                        trendRows.push({
                            "District Manager": pmrManagerName,
                            "Employee Code": pmrCode,
                            "Representative": pmrName,
                            "Period": format(m, 'MMMM yyyy'),
                            "Total Sales Calls": count
                        });
                    });

                    // --- 3. PROCESS SPECIALTY SHEET ---
                    Object.entries(specialtyCountMap).forEach(([spec, count]) => {
                        specialtyRows.push({
                            "District Manager": pmrManagerName,
                            "Employee Code": pmrCode,
                            "Representative": pmrName,
                            "Medical Specialty": spec,
                            "Total Visits": count,
                            "Period": format(refDate, 'MMMM yyyy')
                        });
                    });
                }));
            }

            const wb = XLSX.utils.book_new();
            
            const wsPerf = XLSX.utils.json_to_sheet(performanceRows.sort((a,b) => a.Representative.localeCompare(b.Representative)));
            XLSX.utils.book_append_sheet(wb, wsPerf, "Performance Audit");

            const wsTrend = XLSX.utils.json_to_sheet(trendRows.sort((a,b) => a.Representative.localeCompare(b.Representative) || a.Period.localeCompare(b.Period)));
            XLSX.utils.book_append_sheet(wb, wsTrend, "Calls for 3 Months");

            const wsSpec = XLSX.utils.json_to_sheet(specialtyRows.sort((a,b) => a.Representative.localeCompare(b.Representative) || b["Total Visits"] - a["Total Visits"]));
            XLSX.utils.book_append_sheet(wb, wsSpec, "Visits per Specialty");
            
            const territoryName = selectedManagerId === "all" ? "Global" : (managers.find(m => m.uid === selectedManagerId)?.name || "Territory");
            const fileName = `Audit_Insights_${territoryName.replace(/\s+/g, '_')}_${selectedMonth}.xlsx`;
            XLSX.writeFile(wb, fileName);

            toast({ title: "Audit Exported", description: `Compiled insights for ${performanceRows.length} representatives.` });

        } catch (error: any) {
            console.error("Audit Engine Error:", error);
            toast({ variant: "destructive", title: "Export Failed", description: "The server timed out or data was temporarily unavailable." });
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="flex flex-col items-center justify-center min-h-[400px] w-full animate-in fade-in duration-500 space-y-8">
            <Card className="max-w-2xl w-full border-2 shadow-lg rounded-2xl overflow-hidden">
                <CardHeader className="bg-primary/5 border-b-2 text-center py-10">
                    <div className="mx-auto bg-primary/10 w-16 h-16 rounded-full flex items-center justify-center mb-4">
                        <Trophy className="w-8 h-8 text-primary" />
                    </div>
                    <CardTitle className="text-3xl font-black font-headline text-primary tracking-tight">
                        Performance Audit Engine
                    </CardTitle>
                    <CardDescription className="text-base mt-2">
                        Extract KPI records and multi-dimensional insights for field personnel.
                    </CardDescription>
                </CardHeader>
                <CardContent className="p-10 space-y-8">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                        <div className="space-y-4">
                            <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                                <Users className="w-3 h-3" /> Select Territory
                            </p>
                            <Select value={selectedManagerId} onValueChange={setSelectedManagerId}>
                                <SelectTrigger className="h-12 font-headline border-2 rounded-xl bg-muted/30">
                                    <SelectValue placeholder="Select Territory" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="all">All Districts (Global)</SelectItem>
                                    {managers.map(m => (
                                        <SelectItem key={m.uid} value={m.uid}>
                                            {m.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="space-y-4">
                            <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Select Audit Period</p>
                            <Select value={selectedMonth} onValueChange={setSelectedMonth}>
                                <SelectTrigger className="h-12 font-headline border-2 rounded-xl bg-muted/30">
                                    <SelectValue placeholder="Select Period" />
                                </SelectTrigger>
                                <SelectContent>
                                    {months.map(m => (
                                        <SelectItem key={m.value} value={m.value}>
                                            {m.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </div>

                    <div className="space-y-4 pt-4">
                        <Button 
                            onClick={handleGenerateReport} 
                            disabled={loading || !selectedManagerId} 
                            size="lg"
                            className="w-full h-20 text-xl font-black font-headline rounded-2xl shadow-xl transition-all active:scale-95 group"
                        >
                            {loading ? (
                                <><Loader2 className="mr-3 h-6 w-6 animate-spin" /> Batch Processing...</>
                            ) : (
                                <><FileSpreadsheet className="mr-3 h-6 w-6 group-hover:scale-110 transition-transform" /> Generate Multi-Sheet Audit (.xlsx)</>
                            )}
                        </Button>
                    </div>
                </CardContent>
            </Card>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-w-2xl w-full">
                <Card className="border-2 shadow-sm bg-muted/20">
                    <CardContent className="p-4 flex items-start gap-3">
                        <Info className="w-5 h-5 text-primary shrink-0 mt-0.5" />
                        <div className="space-y-1">
                            <p className="text-[10px] font-black uppercase tracking-widest text-primary">Balanced Batching</p>
                            <p className="text-[11px] text-muted-foreground leading-relaxed">
                                The engine processes 5 representatives at a time to balance high-speed generation with browser memory stability.
                            </p>
                        </div>
                    </CardContent>
                </Card>
                <Card className="border-2 shadow-sm bg-muted/20">
                    <CardContent className="p-4 flex items-start gap-3">
                        <Activity className="w-5 h-5 text-primary shrink-0 mt-0.5" />
                        <div className="space-y-1">
                            <p className="text-[10px] font-black uppercase tracking-widest text-primary">Data Accuracy</p>
                            <p className="text-[11px] text-muted-foreground leading-relaxed">
                                Audits include rolling 3-month historical trends and detailed medical specialty distribution sheets.
                            </p>
                        </div>
                    </CardContent>
                </Card>
            </div>
        </div>
    );
}
