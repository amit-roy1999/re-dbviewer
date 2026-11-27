// Seed data for local development: mongodb://root:redev@localhost:27017/re_dbviewer?authSource=admin
db = db.getSiblingDB("re_dbviewer");

db.createCollection("users", {
  validator: {
    $jsonSchema: {
      bsonType: "object",
      required: ["email", "name"],
      properties: {
        email: { bsonType: "string" },
        name: { bsonType: "string" },
        age: { bsonType: ["int", "null"] },
      },
    },
  },
});

const users = db.users.insertMany([
  { email: "ada@example.com", name: "Ada Lovelace", age: 36, tags: ["math", "poet"], address: { city: "London", zip: "N1" }, createdAt: new Date("2026-01-02T10:00:00Z") },
  { email: "alan@example.com", name: "Alan Turing", age: 41, tags: ["crypto"], address: { city: "Manchester", zip: "M1" }, createdAt: new Date("2026-02-14T09:30:00Z") },
  { email: "grace@example.com", name: "Grace Hopper", age: 85, tags: ["cobol", "navy"], address: { city: "New York", zip: "10001" }, createdAt: new Date("2026-03-09T12:15:00Z") },
  { email: "linus@example.com", name: "Linus Torvalds", age: null, tags: [], address: { city: "Portland" }, createdAt: new Date("2026-04-01T08:00:00Z") },
]).insertedIds;

db.users.createIndex({ email: 1 }, { unique: true, name: "email_unique" });
db.users.createIndex({ "address.city": 1 });

const ids = Object.values(users);
const orders = [];
for (let i = 0; i < 40; i++) {
  orders.push({
    userId: ids[i % ids.length],
    total: NumberDecimal(String((i * 7.25 + 3).toFixed(2))),
    status: ["new", "paid", "shipped", "cancelled"][i % 4],
    items: [{ sku: `SKU-${i % 6}`, qty: (i % 3) + 1 }],
    placedAt: new Date(Date.UTC(2026, i % 12, (i % 27) + 1)),
  });
}
db.orders.insertMany(orders);
db.orders.createIndex({ userId: 1, placedAt: -1 });
