import { Prisma } from "@prisma/client";
import { prisma } from "../../db/prisma.js";

export const NotificationCategory = {
  ATTENDANCE: "ATTENDANCE",
  LEAVE: "LEAVE",
  SUBSTITUTE: "SUBSTITUTE",
  IMPORT: "IMPORT",
  ASSESSMENT: "ASSESSMENT",
  SYSTEM: "SYSTEM",
} as const;

export async function notifyUser(opts: {
  recipientId: string;
  title: string;
  message: string;
  category?: string;
  link?: string;
  tx?: Prisma.TransactionClient;
}) {
  const client = opts.tx ?? prisma;
  return client.notification.create({
    data: {
      recipient_id: opts.recipientId,
      title: opts.title.slice(0, 150),
      message: opts.message,
      category: opts.category ?? NotificationCategory.SYSTEM,
      link: (opts.link ?? "").slice(0, 255),
    },
  });
}
