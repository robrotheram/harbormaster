export type Change = {
  repo: "availability-api" | "rider-web";
  path: string;
  before: string;
  first: string;
  revised?: string;
  group: "concurrency" | "retry" | "client" | "generated";
};

const basicTests = `it("reserves the last bike", async () => {
  await seedStation({ bikes: 1 })
  expect((await book("maya")).status).toBe(201)
  expect(await bikesLeft()).toBe(0)
})

it("rejects a request at an empty station", async () => {
  await seedStation({ bikes: 0 })
  expect((await book("sam")).status).toBe(409)
})`;

export const files: Change[] = [
  {
    repo: "availability-api",
    path: "src/reserve.ts",
    group: "concurrency",
    before: `export async function reserve(input: Booking) {
  return db.createReservation(input)
}`,
    first: `export async function reserve(input: Booking) {
  return oncePerKey(input, async (tx) => {
    const { bikes } = await tx.station(input.stationId)
    if (bikes < 1) throw new SoldOut()
    await tx.setBikes(input.stationId, bikes - 1)
    return tx.createReservation(input)
  })
}`,
    revised: `export async function reserve(input: Booking) {
  return oncePerKey(input, async (tx) => {
    const result = await tx.query(
      "UPDATE stations SET bikes = bikes - 1 " +
      "WHERE id = $1 AND bikes > 0",
      [input.stationId],
    )
    if (result.rowCount !== 1) throw new SoldOut()
    return tx.createReservation(input)
  })
}`,
  },
  {
    repo: "availability-api",
    path: "test/reserve.test.ts",
    group: "concurrency",
    before: `it("creates a reservation", async () => {
  await seedStation({ bikes: 2 })
  expect((await book("maya")).status).toBe(201)
})`,
    first: basicTests,
    revised: `${basicTests}

it("gives the last bike to just one rider", async () => {
  await seedStation({ bikes: 1 })
  const replies = await Promise.all([book("maya"), book("sam")])
  expect(replies.map(r => r.status).sort()).toEqual([201, 409])
  expect(await reservationCount()).toBe(1)
  expect(await bikesLeft()).toBe(0)
})`,
  },
  {
    repo: "availability-api",
    path: "src/oncePerKey.ts",
    group: "retry",
    before: "",
    first: `export function oncePerKey(input: Booking, create: Create) {
  return db.transaction(async (tx) => {
    const { riderId, stationId, key } = input
    await tx.lockRequest(riderId, key)
    const prior = await tx.findReservation(riderId, key)
    if (!prior) return create(tx)
    if (prior.stationId !== stationId) throw new KeyReuse()
    return prior
  })
}`,
  },
  {
    repo: "availability-api",
    path: "test/retry.test.ts",
    group: "retry",
    before: "",
    first: `it("replays a booking after the station sells out", async () => {
  await seedStation({ bikes: 1 })
  const first = await book("maya", { key: "trip-42" })
  const retry = await book("maya", { key: "trip-42" })
  expect(retry.status).toBe(201)
  expect(retry.body.id).toBe(first.body.id)
  expect(await reservationCount()).toBe(1)
  expect(await bikesLeft()).toBe(0)
})`,
  },
  {
    repo: "availability-api",
    path: "src/routes/reservations.ts",
    group: "client",
    before: `export async function post(req: Request, res: Response) {
  const booking = await reserve(readBooking(req))
  return res.status(201).json(booking)
}`,
    first: `export async function post(req: Request, res: Response) {
  try {
    const booking = await reserve(readBooking(req))
    return res.status(201).json(booking)
  } catch (error) {
    if (error instanceof SoldOut) {
      return res.status(409).json({ code: "SOLD_OUT" })
    }
    throw error
  }
}`,
  },
  {
    repo: "rider-web",
    path: "src/ReserveButton.tsx",
    group: "client",
    before: `async function onReserve() {
  const response = await book(stationId, requestKey)
  if (!response.ok) throw new BookingError()
  showConfirmation(await response.json())
}`,
    first: `async function onReserve() {
  const response = await book(stationId, requestKey)
  if (response.status === 409) {
    const { code } = await response.json()
    if (code === "SOLD_OUT") {
      setBikes(0)
      return showAlert("No bikes left. Try another station.")
    }
  }
  if (!response.ok) throw new BookingError()
  showConfirmation(await response.json())
}`,
  },
  {
    repo: "rider-web",
    path: "test/ReserveButton.test.tsx",
    group: "client",
    before: "",
    first: `it("offers another station when the last bike goes", async () => {
  mockBooking(409, { code: "SOLD_OUT" })
  renderStation({ bikes: 1 })
  await user.click(screen.getByRole("button", { name: "Reserve" }))
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "No bikes left. Try another station.",
  )
  expect(screen.queryByText("Bike reserved")).toBeNull()
})`,
  },
  {
    repo: "availability-api",
    path: "openapi/reservations.yaml",
    group: "generated",
    before: `responses:
  "201":
    description: Bike reserved`,
    first: `responses:
  "201":
    description: Bike reserved
  "409":
    description: No bikes available
    content:
      application/json:
        schema:
          type: object
          required: [code]
          properties:
            code: { type: string, enum: [SOLD_OUT] }`,
  },
  {
    repo: "rider-web",
    path: "src/generated/reservations.ts",
    group: "generated",
    before: `export type BookingResponse = {
  status: 201
  body: Reservation
}`,
    first: `export type BookingResponse =
  | { status: 201; body: Reservation }
  | { status: 409; body: { code: "SOLD_OUT" } }`,
  },
  {
    repo: "rider-web",
    path: "src/generated/sold-out.schema.json",
    group: "generated",
    before: "",
    first: `{
  "type": "object",
  "required": ["code"],
  "properties": {
    "code": { "type": "string", "enum": ["SOLD_OUT"] }
  }
}`,
  },
];
