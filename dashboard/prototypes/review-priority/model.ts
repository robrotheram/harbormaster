// Illustrative snapshots only. No repository, scanner, or agent is contacted.
export type Revision = 1 | 2;
export type Severity = "Critical" | "High" | "Medium" | "Low";
export type Change = "New" | "Existing" | "Unknown" | "Fixed";

export type Finding = {
  id: string;
  severity: Severity;
  change: Change;
  type: "Dependency" | "Secret" | "Configuration";
  name: string;
  version?: string;
  repo: string;
  path?: string;
  line?: number;
  fix: string;
  fileId?: string;
};

export type ReviewFile = {
  id: string;
  repo: string;
  path: string;
  diff: string;
  start: number;
  reason: string;
  priority: number;
  related?: string;
  urgent?: boolean;
  fingerprint: string;
};

export type PathRule = { repo: string; path: string; priority: number };

const lockfile = { repo: "api", path: "package-lock.json" };
const dependency = { ...lockfile, type: "Dependency", fileId: "lock" } as const;

export function findings(revision: Revision): Finding[] {
  const change = revision === 1 ? "New" : "Fixed";
  return [
    {
      ...dependency,
      id: "DEMO-101",
      severity: "Critical",
      change,
      name: "example-parser",
      version: "2.4.0",
      line: 183,
      fix: "2.4.1",
    },
    {
      ...dependency,
      id: "DEMO-102",
      severity: "High",
      change,
      name: "route-kit",
      version: "1.8.2",
      line: 186,
      fix: "1.8.5",
    },
    {
      id: "DEMO-103",
      severity: "High",
      change: "Existing",
      type: "Secret",
      name: "Suspected API token",
      repo: "api",
      path: "config/staging.env",
      line: 14,
      fix: "Check credential",
    },
    {
      id: "DEMO-104",
      severity: "Medium",
      change: "Existing",
      type: "Configuration",
      name: "Missing memory limit",
      repo: "ops",
      path: "deploy/api.yaml",
      line: 27,
      fix: "Set a limit",
    },
    {
      id: "DEMO-105",
      severity: "Medium",
      change: "Unknown",
      type: "Dependency",
      name: "station-client",
      version: "3.0.1",
      repo: "web",
      fix: "No fix listed",
    },
    {
      ...dependency,
      id: "DEMO-106",
      severity: "Low",
      change: "Existing",
      name: "bike-utils",
      version: "1.2.0",
      line: 177,
      fix: "1.2.3",
    },
    {
      ...dependency,
      id: "DEMO-107",
      severity: "Medium",
      change: "Fixed",
      name: "example-calendar",
      version: "1.6.0",
      line: 180,
      fix: "1.6.1",
    },
  ];
}

// Each patch compares the proposed tree with its base. Only the lockfile
// and regression test receive new sample fingerprints after the correction.
export function files(revision: Revision, rules: PathRule[]): ReviewFile[] {
  const corrected = revision === 2;
  const changes: ReviewFile[] = [
    {
      id: "readme",
      repo: "api",
      path: "README.md",
      start: 14,
      priority: 1,
      reason: "Documentation changed",
      fingerprint: "51f1be76",
      diff: ` ## Reserve a bike
-Return the rider's booking ID.
+Return the booking ID on success.
+When the station is empty, return 409 with SOLD_OUT.`,
    },
    {
      id: "schema",
      repo: "api",
      path: "db/schema.sql",
      start: 62,
      priority: 3,
      reason: "Database schema changed",
      fingerprint: "831b7532",
      diff: ` CREATE TABLE stations (
   id UUID PRIMARY KEY,
-  bikes INTEGER NOT NULL
+  bikes INTEGER NOT NULL CHECK (bikes >= 0)
 );`,
    },
    {
      ...lockfile,
      id: "lock",
      start: 176,
      priority: 1,
      reason: "Dependency file changed",
      fingerprint: corrected ? "ef9e5260" : "68746ac3",
      diff: `     "node_modules/bike-utils": {
       "version": "1.2.0"
     },
     "node_modules/example-calendar": {
-      "version": "1.6.0"
+      "version": "1.6.1"
     },
     "node_modules/example-parser": {
-      "version": "2.3.8"
+      "version": "${corrected ? "2.4.1" : "2.4.0"}"
     },
     "node_modules/route-kit": {
-      "version": "1.8.0"
+      "version": "${corrected ? "1.8.5" : "1.8.2"}"
     },`,
    },
    {
      id: "reserve",
      repo: "api",
      path: "src/reserve.ts",
      start: 38,
      priority: 4,
      reason: "Named in the failed test",
      related: "test",
      fingerprint: "9df7ec38",
      diff: ` export function reserve(input: Booking) {
   return db.transaction(async (tx) => {
-    const station = await tx.station(input.stationId)
-    if (!station.bikes) throw new SoldOut()
-    await tx.setBikes(station.id, station.bikes - 1)
+    const result = await tx.query(
+      "UPDATE stations SET bikes = bikes - 1 " +
+      "WHERE id = $1 AND bikes > 0",
+      [input.stationId],
+    )
+    if (result.rowCount !== 1) throw new SoldOut()
     return tx.createReservation(input)
   })
 }`,
    },
    {
      id: "status",
      repo: "api",
      path: "src/status.ts",
      start: 27,
      priority: 2,
      reason: "Application code changed",
      fingerprint: "c3a751e2",
      diff: ` export function respond(error: Error, res: Response) {
-  if (error instanceof SoldOut) return res.sendStatus(400)
+  if (error instanceof SoldOut) {
+    return res.status(409).json({ code: "SOLD_OUT" })
+  }
   return res.sendStatus(500)
 }`,
    },
    {
      id: "test",
      repo: "api",
      path: "test/reserve.test.ts",
      start: 31,
      priority: 2,
      reason: "Test changed",
      related: "reserve",
      fingerprint: corrected ? "d5861c0a" : "11892dbe",
      diff:
        ` it("rejects bookings at an empty station", async () => {
   await seedStation({ bikes: 0 })
-  expect((await book("maya")).status).toBe(400)
+  const response = await book("maya")
+  expect(response.status).toBe(409)
+  expect(response.body.code).toBe("SOLD_OUT")
 })` +
        (corrected
          ? `
+
+it("books the last bike only once", async () => {
+  await seedStation({ bikes: 1 })
+  const replies = await Promise.all([book("maya"), book("sam")])
+  expect(replies.map(r => r.status).sort()).toEqual([201, 409])
+  expect(await reservationCount()).toBe(1)
+})`
          : ""),
    },
    {
      id: "button",
      repo: "web",
      path: "ui/button.tsx",
      start: 17,
      priority: 2,
      reason: "Application code changed",
      fingerprint: "77cf5130",
      diff: ` async function onReserve() {
   const response = await book(stationId)
+  if (response.status === 409) {
+    setBikes(0)
+    return showAlert(messages.empty)
+  }
   if (!response.ok) throw new BookingError()
   showConfirmation(await response.json())
 }`,
    },
    {
      id: "messages",
      repo: "web",
      path: "ui/messages.json",
      start: 9,
      priority: 1,
      reason: "Copy changed",
      fingerprint: "445b38d2",
      diff: `   "reserve": "Reserve a bike",
+  "empty": "No bikes left. Try another station.",
   "reserved": "Bike reserved"`,
    },
  ];

  const alerts = findings(revision).filter((f) => f.change === "New");
  for (const file of changes) {
    for (const issue of alerts) {
      if (issue.fileId !== file.id) continue;
      if (issue.severity === "Critical" || issue.type === "Secret") {
        file.urgent = true;
        file.priority = 5;
        file.reason =
          issue.type === "Secret"
            ? "Possible secret"
            : "New Critical vulnerability";
      } else if (issue.severity === "High" && file.priority < 4) {
        file.priority = 4;
        file.reason = "New High vulnerability";
      }
    }
    for (const rule of rules) {
      const path = rule.path.replace(/\/+$/, "");
      if (
        file.repo === rule.repo &&
        (file.path === rule.path || file.path.startsWith(path + "/")) &&
        [3, 4, 5].includes(rule.priority) &&
        rule.priority > file.priority
      ) {
        file.priority = rule.priority;
        file.reason = "Project priority for " + rule.path;
      }
    }
  }
  return changes;
}

export function suggested(
  files: ReviewFile[],
  blockerIds: string[],
): ReviewFile[] {
  const blockers = new Set(blockerIds);
  const rank = (file: ReviewFile) => {
    if (blockers.has(file.id)) return 7;
    if (file.urgent) return 6;
    return file.priority;
  };
  return files
    .filter((file) => rank(file) >= 3)
    .sort(
      (a, b) =>
        rank(b) - rank(a) ||
        Number(b.id === "reserve") - Number(a.id === "reserve"),
    )
    .slice(0, 5);
}
