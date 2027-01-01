import * as z from "zod/v4";

const maxCardId = "9223372036854775807";

export const cardIdSchema = z.string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine(value => value.length < maxCardId.length || value <= maxCardId, "Card ID exceeds the signed 64-bit range")
  .meta({
    format: "int64",
    description: "Positive signed 64-bit integer as a decimal string without leading zeros.",
  });
