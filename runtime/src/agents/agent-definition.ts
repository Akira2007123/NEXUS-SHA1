import { z } from "zod";
import { AgentIdSchema, TextSchema } from "../core/primitives.ts";

/**
 * A specialist that the runtime can give work to. The files in `global/agents/` are the
 * source. The runtime reads them and never writes them.
 */
export const AgentDefinitionSchema = z
  .strictObject({
    id: AgentIdSchema,
    description: TextSchema,
    /** Left out when the agent uses the model of the main session. */
    model: TextSchema.exactOptional(),
    /**
     * Every tool that the agent may use. Always written out: in Claude Code, a file without
     * this list gives the agent all tools, and that must not happen by accident.
     */
    tools: z
      .array(TextSchema.refine((tool) => tool !== "*", "Name each tool instead of using *"))
      .readonly(),
    instructions: TextSchema,
  })
  .readonly();
export interface AgentDefinition extends z.infer<typeof AgentDefinitionSchema> {}
