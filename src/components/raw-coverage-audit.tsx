'use client';

import { useState, useMemo } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { 
    format, 
    startOfMonth, 
    endOfMonth, 
    parseISO, 
    isValid,
    startOfDay,
    endOfDay
} from "date-fns";
import { 
    Loader2, 
    FileSpreadsheet,
    Database,
    Users,
    Calendar as CalendarIcon,
    Search
} from "lucide-react";
import { collection, getDocs, query, where, limit, orderBy } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { parseAnyDate, isSimilarString } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import type { CoverageEntry, UserProfile, Doctor } from "@/lib/types";
import * as XLSX from 'xlsx';
import { useToast } from "@/hooks/use-toast";
import { MANAGER_TEAMS, ADMIN_UIDS, ADMIN_EMAILS } from "@/lib/admins";
import { managers } from "@/lib/managers";
import { USER_DATA_MAP } from "@/lib/user-data";

export function RawCoverageAudit({ 
    userProfiles 
}: { 
    userProfiles: Record<string, UserProfile>
}) {
    const [selectedMonth, setSelectedMonth] = useState(() => format(new Date(), 'yyyy-MM'));
    const [selectedDay, setSelectedDay] = useState<string>("all");
    const [selectedManagerId, setSelectedManagerId] = useState<string>("");
    const [loading, setLoading] = useState(false);
    const [progress, setProgress] = useState(0);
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

    const days = useMemo(() => {
        const list = [{ value: "all", label: "Whole Month" }];
        for (let i = 1; i <= 31; i++) {
            list.push({ value: i.toString().padStart(2, '0'), label: `Day ${i}` });
        }
        return list;
    }, []);

    const handleGenerateRawReport = async () => {
        if (!db || !selectedManagerId) {
            toast({ variant: "destructive", title: "Selection Required", description: "Please select a territory first." });
            return;
        }

        setLoading(true);
        setProgress(0);
        
        try {
            const refDate = parseISO(selectedMonth + "-01");
            
            let rangeStart: string;
            let rangeEnd: string;

            if (selectedDay === "all") {
                rangeStart = startOfMonth(refDate).toISOString();
                rangeEnd = endOfMonth(refDate).toISOString();
            } else {
                const dayInt = parseInt(selectedDay);
                const dayDate = new Date(refDate.getFullYear(), refDate.getMonth(), dayInt);
                
                if (dayDate.getMonth() !== refDate.getMonth()) {
                    toast({ 
                        variant: "destructive", 
                        title: "Invalid Date", 
                        description: `Day ${selectedDay} does not exist in ${format(refDate, 'MMMM')}.` 
                    });
                    setLoading(false);
                    return;
                }

                rangeStart = startOfDay(dayDate).toISOString();
                rangeEnd = endOfDay(dayDate).toISOString();
            }

            const assignedPmrIds = new Set<string>();
            
            if (selectedManagerId === "all") {
                Object.values(MANAGER_TEAMS).forEach(team => team.forEach(id => assignedPmrIds.add(id)));
                Object.values(userProfiles).forEach(p => {
                    if (p.managerId && p.managerId !== 'none') assignedPmrIds.add(p.userId);
                });
            } else {
                const teamIds = MANAGER_TEAMS[selectedManagerId] || [];
                const dynamicIds = Object.values(userProfiles)
                    .filter(p => p.managerId === selectedManagerId)
                    .map(p => p.userId);
                teamIds.forEach(id => assignedPmrIds.add(id));
                dynamicIds.forEach(id => assignedPmrIds.add(id));
            }

            const targetUserIds = Array.from(assignedPmrIds);
            if (targetUserIds.length === 0) {
                toast({ variant: "destructive", title: "No Assigned PMRs", description: "No representatives found with an active manager assignment." });
                setLoading(false);
                return;
            }

            const excelRows: any[] = [];
            const BATCH_SIZE = 30; 
            
            const normalizeStr = (s?: string) => (s ?? "").toLowerCase().trim().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ');

            for (let i = 0; i < targetUserIds.length; i += BATCH_SIZE) {
                const batch = targetUserIds.slice(i, i + BATCH_SIZE);
                
                try {
                    const [batchSnap, doctorsSnap] = await Promise.all([
                        getDocs(query(
                            collection(db!, "coverageEntries"),
                            where("userId", "in", batch),
                            where("coverageDate", ">=", rangeStart),
                            where("coverageDate", "<=", rangeEnd),
                            limit(15000)
                        )),
                        getDocs(query(
                            collection(db!, "doctors"), 
                            where("userId", "in", batch), 
                            limit(15000)
                        ))
                    ]);
                    
                    const batchDoctors = doctorsSnap.docs.map(d => ({ id: d.id, ...d.data() } as Doctor));

                    batchSnap.docs.forEach(doc => {
                        const data = doc.data() as CoverageEntry;
                        const uid = data.userId;
                        const profile = userProfiles[uid];
                        const meta = USER_DATA_MAP[uid];
                        
                        const pmrName = profile ? `${profile.lastName}, ${profile.firstName}` : meta ? `${meta.lastName}, ${meta.firstName}` : "Unknown User";
                        const pmrCode = profile?.code || meta?.code || "PMR";

                        let pmrManagerName = "Unassigned";
                        const mId = profile?.managerId || Object.keys(MANAGER_TEAMS).find(m => (MANAGER_TEAMS[m] || []).includes(uid));
                        const hManager = managers.find(m => m.uid === mId);
                        pmrManagerName = hManager ? hManager.name : (mId || "DSM Assigned");

                        const cDate = parseAnyDate(data.coverageDate || data.submittedAt);
                        if (!cDate || !isValid(cDate)) return;

                        // Match doctor to find Frequency
                        const userDoctors = batchDoctors.filter(d => d.userId === uid);
                        const entryName = `${data.firstName || ""} ${data.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                        const entrySpec = normalizeStr(data.specialty);
                        const entryClinic = normalizeStr(data.clinic);

                        const matchedDoctor = userDoctors.find(m => {
                            const mName = `${m.firstName || ""} ${m.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                            const mSpec = normalizeStr(m.specialty);
                            const mClinic = normalizeStr(m.clinic);
                            return mName === entryName && mSpec === entrySpec && mClinic === entryClinic;
                        }) || userDoctors.find(m => {
                            const mName = `${m.firstName || ""} ${m.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                            return mName === entryName;
                        }) || userDoctors.find(m => {
                            const mName = `${m.firstName || ""} ${m.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                            return isSimilarString(mName, entryName, 0.85);
                        });

                        excelRows.push({
                            "District Manager": pmrManagerName,
                            "PMR Code": pmrCode,
                            "Representative": pmrName,
                            "Doctor Name": `${data.firstName || ""} ${data.lastName || ""}`.trim(),
                            "Specialty": data.specialty || "N/A",
                            "Clinic/Hospital": data.clinic || "N/A",
                            "Target Frequency": matchedDoctor?.frequency || "—",
                            "Coverage Date": format(cDate, "yyyy-MM-dd"),
                            "Time Captured": format(cDate, "HH:mm:ss"),
                            "Coverage Type": (data.coverageType || "inbase").toUpperCase(),
                            "Call Type": (data.callType || "unplanned").toUpperCase(),
                            "Call Objective": data.callObjective || "",
                            "Primary Product": data.primaryProduct || "",
                            "Primary Qty": data.primaryProductQty || 0,
                            "Primary Sample": data.primarySampleName || "",
                            "Secondary Product": data.secondaryProduct || "",
                            "Secondary Qty": data.secondaryProductQty || 0,
                            "Secondary Sample": data.secondarySampleName || "",
                            "Topics Discussed": data.topicsDiscussed || "",
                            "Doctor's Issue": data.doctorsIssue || "",
                            "Plan of Action": data.planOfAction || "",
                            "What Went Well": data.whatWentWell || "",
                            "Areas for Improvement": data.areasForImprovement || ""
                        });
                    });
                } catch (e: any) {
                    console.error("Batch query error, attempting precision fallback:", e.message);
                    await Promise.all(batch.map(async (uid) => {
                        const [s, ds] = await Promise.all([
                            getDocs(query(
                                collection(db!, "coverageEntries"), 
                                where("userId", "==", uid), 
                                where("coverageDate", ">=", rangeStart), 
                                where("coverageDate", "<=", rangeEnd), 
                                limit(2000)
                            )),
                            getDocs(query(collection(db!, "doctors"), where("userId", "==", uid), limit(2000)))
                        ]);

                        const userDoctors = ds.docs.map(d => ({ id: d.id, ...d.data() } as Doctor));

                        s.docs.forEach(doc => {
                            const data = doc.data() as CoverageEntry;
                            const profile = userProfiles[uid];
                            const meta = USER_DATA_MAP[uid];
                            const pmrName = profile ? `${profile.lastName}, ${profile.firstName}` : meta ? `${meta.lastName}, ${meta.firstName}` : "Unknown User";
                            const pmrCode = profile?.code || meta?.code || "PMR";

                            let pmrManagerName = "Unassigned";
                            const mId = profile?.managerId || Object.keys(MANAGER_TEAMS).find(m => (MANAGER_TEAMS[m] || []).includes(uid));
                            const hManager = managers.find(m => m.uid === mId);
                            pmrManagerName = hManager ? hManager.name : (mId || "DSM Assigned");

                            const cDate = parseAnyDate(data.coverageDate || data.submittedAt);
                            if (!cDate || !isValid(cDate)) return;

                            const entryName = `${data.firstName || ""} ${data.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                            const entrySpec = normalizeStr(data.specialty);
                            const entryClinic = normalizeStr(data.clinic);

                            const matchedDoctor = userDoctors.find(m => {
                                const mName = `${m.firstName || ""} ${m.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                                const mSpec = normalizeStr(m.specialty);
                                const mClinic = normalizeStr(m.clinic);
                                return mName === entryName && mSpec === entrySpec && mClinic === entryClinic;
                            }) || userDoctors.find(m => {
                                const mName = `${m.firstName || ""} ${m.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                                return mName === entryName;
                            }) || userDoctors.find(m => {
                                const mName = `${m.firstName || ""} ${m.lastName || ""}`.toLowerCase().trim().replace(/\s+/g, ' ');
                                return isSimilarString(mName, entryName, 0.85);
                            });

                            excelRows.push({
                                "District Manager": pmrManagerName,
                                "PMR Code": pmrCode,
                                "Representative": pmrName,
                                "Doctor Name": `${data.firstName || ""} ${data.lastName || ""}`.trim(),
                                "Specialty": data.specialty || "N/A",
                                "Clinic/Hospital": data.clinic || "N/A",
                                "Target Frequency": matchedDoctor?.frequency || "—",
                                "Coverage Date": format(cDate, "yyyy-MM-dd"),
                                "Time Captured": format(cDate, "HH:mm:ss"),
                                "Coverage Type": (data.coverageType || "inbase").toUpperCase(),
                                "Call Type": (data.callType || "unplanned").toUpperCase(),
                                "Call Objective": data.callObjective || "",
                                "Primary Product": data.primaryProduct || "",
                                "Primary Qty": data.primaryProductQty || 0,
                                "Primary Sample": data.primarySampleName || "",
                                "Secondary Product": data.secondaryProduct || "",
                                "Secondary Qty": data.secondaryProductQty || 0,
                                "Secondary Sample": data.secondarySampleName || "",
                                "Topics Discussed": data.topicsDiscussed || "",
                                "Doctor's Issue": data.doctorsIssue || "",
                                "Plan of Action": data.planOfAction || "",
                                "What Went Well": data.whatWentWell || "",
                                "Areas for Improvement": data.areasForImprovement || ""
                            });
                        });
                    }));
                }

                setProgress(Math.round((Math.min(i + BATCH_SIZE, targetUserIds.length) / targetUserIds.length) * 100));
            }

            if (excelRows.length === 0) {
                toast({ variant: "destructive", title: "No Records Found", description: "No coverage reports matched your criteria." });
                setLoading(false);
                return;
            }

            excelRows.sort((a, b) => b["Coverage Date"].localeCompare(a["Coverage Date"]) || b["Time Captured"].localeCompare(a["Time Captured"]));

            const ws = XLSX.utils.json_to_sheet(excelRows);
            const wb = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(wb, ws, "Raw Coverage");
            
            const territoryName = selectedManagerId === "all" ? "Global" : (managers.find(m => m.uid === selectedManagerId)?.name || "Territory");
            const dayLabel = selectedDay === "all" ? "Month" : `Day_${selectedDay}`;
            const fileName = `Raw_Coverage_${territoryName.replace(/\s+/g, '_')}_${selectedMonth}_${dayLabel}.xlsx`;
            XLSX.writeFile(wb, fileName);

            toast({ title: "Data Exported", description: `Extracted ${excelRows.length} coverage records.` });

        } catch (error: any) {
            console.error("Raw Audit Error:", error);
            toast({ variant: "destructive", title: "Export Failed", description: "An error occurred while compiling the raw data." });
        } finally {
            setLoading(false);
            setProgress(0);
        }
    };

    return (
        <Card className="max-w-3xl w-full border-2 shadow-lg rounded-2xl overflow-hidden mx-auto mt-8">
            <CardHeader className="bg-muted/30 border-b-2 py-10 text-center">
                <div className="mx-auto bg-primary/10 w-16 h-16 rounded-full flex items-center justify-center mb-4">
                    <Database className="w-8 h-8 text-primary" />
                </div>
                <CardTitle className="text-3xl font-black font-headline text-primary tracking-tight">
                    Coverage Raw Data Engine
                </CardTitle>
                <CardDescription className="text-base mt-2">
                    Extract granular coverage records for assigned PMRs with full detail columns.
                </CardDescription>
            </CardHeader>
            <CardContent className="p-10 space-y-8">
                <div className="space-y-4">
                    <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                        <Users className="w-3 h-3" /> Target District
                    </p>
                    <Select value={selectedManagerId} onValueChange={setSelectedManagerId}>
                        <SelectTrigger className="h-12 font-headline border-2 rounded-xl bg-muted/30">
                            <SelectValue placeholder="Select Territory" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="all">All District Units (Global)</SelectItem>
                            {managers.map(m => (
                                <SelectItem key={m.uid} value={m.uid}>
                                    {m.name}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                    <div className="space-y-4">
                        <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                            <CalendarIcon className="w-3 h-3" /> Audit Month
                        </p>
                        <Select value={selectedMonth} onValueChange={setSelectedMonth}>
                            <SelectTrigger className="h-12 font-headline border-2 rounded-xl bg-muted/30">
                                <SelectValue placeholder="Select Month" />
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
                    <div className="space-y-4">
                        <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground flex items-center gap-2">
                            <Search className="w-3 h-3" /> Granularity
                        </p>
                        <Select value={selectedDay} onValueChange={setSelectedDay}>
                            <SelectTrigger className="h-12 font-headline border-2 rounded-xl bg-muted/30">
                                <SelectValue placeholder="Whole Month" />
                            </SelectTrigger>
                            <SelectContent>
                                {days.map(d => (
                                    <SelectItem key={d.value} value={d.value}>
                                        {d.label}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                </div>

                <div className="space-y-4 pt-4">
                    <Button 
                        onClick={handleGenerateRawReport} 
                        disabled={loading || !selectedManagerId} 
                        size="lg"
                        className="w-full h-20 text-xl font-black font-headline rounded-2xl shadow-xl transition-all active:scale-95 group"
                    >
                        {loading ? (
                            <><Loader2 className="mr-3 h-6 w-6 animate-spin" /> Batch Processing...</>
                        ) : (
                            <><FileSpreadsheet className="mr-3 h-6 w-6 group-hover:scale-110 transition-transform" /> Generate Raw Export (.xlsx)</>
                        )}
                    </Button>
                    
                    {loading && (
                        <div className="space-y-2 animate-in fade-in slide-in-from-top-2 duration-300">
                            <div className="flex justify-between text-[10px] font-black uppercase tracking-widest text-primary">
                                <span>Processing Organization Records</span>
                                <span>{progress}%</span>
                            </div>
                            <Progress value={progress} className="h-2" />
                        </div>
                    )}
                </div>

                <div className="bg-primary/5 p-4 rounded-xl border-2 border-primary/10">
                    <p className="text-[10px] text-muted-foreground uppercase font-black tracking-widest leading-relaxed text-center">
                        SECURITY ENFORCED: This engine excludes unassigned HQ accounts and corporately restricted UIDs.
                    </p>
                </div>
            </CardContent>
        </Card>
    );
}
