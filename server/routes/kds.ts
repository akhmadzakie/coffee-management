import type express from "express";
import { eq, inArray, and, or, not } from "drizzle-orm";
import { db } from "../../src/db/db.ts";
import * as schema from "../../src/db/schema.ts";
import { isValidKitchenStatus } from "../../src/utils/syncSanitizers.ts";
import type { ServerContext } from "../context.ts";

export function registerKdsRoutes(app: express.Express, ctx: ServerContext) {
  const { isDbConnected, offlineState, bumpDataVersion, requireAuth } = ctx;

  // 1. Get Active Kitchen & Bar Tickets
  app.get("/api/kds/tickets", async (req, res) => {
    try {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;
      const station = (req.query.station as string) || "ALL";

      if (!isDbConnected && offlineState) {
        const activeOrders = (offlineState.orders || [])
          .filter(
            (ord: any) =>
              (ord.status === "PAID" || ord.status === "OPEN") &&
              ord.kitchenStatus !== "SERVED" &&
              ord.status !== "VOID" &&
              ord.status !== "CANCELLED"
          )
          .sort((a: any, b: any) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

        const tickets = activeOrders
          .map((ord: any) => {
            let items = (offlineState.order_items || []).filter((it: any) => it.orderId === ord.id);
            if (station !== "ALL") {
              items = items.filter((it: any) => it.printDestination === station);
            }
            return {
              id: ord.id,
              receiptNo: ord.receiptNo,
              orderType: ord.orderType,
              tableNumber: ord.tableNumber,
              customerName: ord.customerName,
              status: ord.status,
              kitchenStatus: ord.kitchenStatus || "QUEUED",
              createdAt: ord.createdAt,
              notes: ord.notes,
              items,
            };
          })
          .filter((t: any) => t.items.length > 0);

        return res.json(tickets);
      }

      const activeOrders = await db
        .select()
        .from(schema.orders)
        .where(
          and(
            or(eq(schema.orders.status, "PAID"), eq(schema.orders.status, "OPEN")),
            not(eq(schema.orders.kitchenStatus, "SERVED")),
            not(eq(schema.orders.status, "VOID")),
            not(eq(schema.orders.status, "CANCELLED"))
          )
        )
        .orderBy(schema.orders.createdAt);

      const tickets = await Promise.all(
        activeOrders.map(async (ord) => {
          let items = await db
            .select()
            .from(schema.orderItems)
            .where(eq(schema.orderItems.orderId, ord.id));

          if (station !== "ALL") {
            items = items.filter((it) => it.printDestination === station);
          }

          return {
            id: ord.id,
            receiptNo: ord.receiptNo,
            orderType: ord.orderType,
            tableNumber: ord.tableNumber,
            customerName: ord.customerName,
            status: ord.status,
            kitchenStatus: ord.kitchenStatus,
            createdAt: ord.createdAt,
            notes: ord.notes,
            items,
          };
        })
      );

      const validTickets = tickets.filter((t) => t.items.length > 0);
      res.json(validTickets);
    } catch (e: any) {
      console.error("Fetch KDS tickets error:", e);
      res.status(500).json({ error: e?.message || "Failed to fetch KDS tickets" });
    }
  });

  // 2. Update Single Order Item Status (QUEUED -> PREPARING -> READY -> SERVED)
  app.post("/api/kds/items/:id/status", async (req, res) => {
    try {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;
      if (authUser.role === "OWNER") {
        return res.status(403).json({ error: "Forbidden: Akun tidak diizinkan mengubah status KDS" });
      }
      const itemId = req.params.id;
      const { status } = req.body;

      if (!status) {
        return res.status(400).json({ error: "Status wajib diisi" });
      }
      if (!isValidKitchenStatus(status)) {
        return res.status(400).json({ error: "Status KDS tidak valid" });
      }

      if (!isDbConnected && offlineState) {
        const item = (offlineState.order_items || []).find((it: any) => it.id === itemId);
        if (!item) {
          return res.status(404).json({ error: "Item pesanan tidak ditemukan" });
        }
        item.itemStatus = status;

        const siblingItems = (offlineState.order_items || []).filter((si: any) => si.orderId === item.orderId);
        const allReady = siblingItems.every((si: any) => si.itemStatus === "READY" || si.itemStatus === "SERVED");
        const allServed = siblingItems.every((si: any) => si.itemStatus === "SERVED");

        const targetOrder = (offlineState.orders || []).find((o: any) => o.id === item.orderId);
        if (targetOrder) {
          if (allServed) targetOrder.kitchenStatus = "SERVED";
          else if (allReady) targetOrder.kitchenStatus = "READY";
          else if (status === "PREPARING") targetOrder.kitchenStatus = "PREPARING";
          targetOrder.updatedAt = new Date().toISOString();
        }

        bumpDataVersion();
        return res.json({ success: true, message: "Status item berhasil diperbarui" });
      }

      await db
        .update(schema.orderItems)
        .set({ itemStatus: status })
        .where(eq(schema.orderItems.id, itemId));

      const item = (await db.select().from(schema.orderItems).where(eq(schema.orderItems.id, itemId)).limit(1))[0];
      if (item) {
        const siblingItems = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, item.orderId));
        const allReady = siblingItems.every((si) => si.itemStatus === "READY" || si.itemStatus === "SERVED");
        const allServed = siblingItems.every((si) => si.itemStatus === "SERVED");

        if (allServed) {
          await db.update(schema.orders).set({ kitchenStatus: "SERVED" }).where(eq(schema.orders.id, item.orderId));
        } else if (allReady) {
          await db.update(schema.orders).set({ kitchenStatus: "READY" }).where(eq(schema.orders.id, item.orderId));
        } else if (status === "PREPARING") {
          await db.update(schema.orders).set({ kitchenStatus: "PREPARING" }).where(eq(schema.orders.id, item.orderId));
        }
      }

      bumpDataVersion();
      res.json({ success: true, message: "Status item berhasil diperbarui" });
    } catch (e: any) {
      res.status(500).json({ error: e?.message || "Failed to update item status" });
    }
  });

  // 3. Update Entire Order Kitchen Status
  app.post("/api/kds/orders/:id/status", async (req, res) => {
    try {
      const authUser = await requireAuth(req, res);
      if (!authUser) return;
      if (authUser.role === "OWNER") {
        return res.status(403).json({ error: "Forbidden: Akun tidak diizinkan mengubah status KDS" });
      }
      const orderId = req.params.id;
      const { status } = req.body;

      if (!status) {
        return res.status(400).json({ error: "Status wajib diisi" });
      }
      if (!isValidKitchenStatus(status)) {
        return res.status(400).json({ error: "Status KDS tidak valid" });
      }

      if (!isDbConnected && offlineState) {
        const targetOrder = (offlineState.orders || []).find((o: any) => o.id === orderId);
        if (!targetOrder) {
          return res.status(404).json({ error: "Order tidak ditemukan" });
        }
        targetOrder.kitchenStatus = status;
        targetOrder.updatedAt = new Date().toISOString();

        for (const it of offlineState.order_items || []) {
          if (it.orderId === orderId) {
            it.itemStatus = status;
          }
        }

        bumpDataVersion();
        return res.json({ success: true, message: `Status tiket diubah menjadi ${status}` });
      }

      await db.transaction(async (tx) => {
        await tx
          .update(schema.orders)
          .set({ kitchenStatus: status })
          .where(eq(schema.orders.id, orderId));

        await tx
          .update(schema.orderItems)
          .set({ itemStatus: status })
          .where(eq(schema.orderItems.orderId, orderId));
      });

      bumpDataVersion();
      res.json({ success: true, message: `Status tiket diubah menjadi ${status}` });
    } catch (e: any) {
      res.status(500).json({ error: e?.message || "Failed to update order status" });
    }
  });

}
