// Model the two database schedules in the sample, without a server or real users.
// A batch reads concurrently. The revised API checks available stock at write time.
export type Rider = "Maya" | "Sam";
type Booking = { rider: Rider; id: string };
type Response = { rider: Rider; status: 201 | 409; message: string };
export function station(bikes: number) {
  return { bikes, booked: [] as Booking[], log: [] as Response[] };
}

export function reserve(
  start: ReturnType<typeof station>,
  riders: Rider[],
  fixed: boolean,
) {
  const booked = [...start.booked],
    log = [...start.log];
  let bikes = start.bikes;
  for (const rider of riders) {
    const previous = booked.find((b) => b.rider === rider);
    const available = fixed ? bikes : start.bikes;
    if (!previous && available === 0) {
      log.push({
        rider,
        status: 409,
        message: "No bikes left. Try another station.",
      });
      continue;
    }
    const booking = previous ?? { rider, id: "B" + (48 + booked.length) };
    if (!previous) {
      bikes = available - 1;
      booked.push(booking);
    }
    log.push({ rider, status: 201, message: booking.id });
  }
  return { bikes, booked, log };
}
