import {z} from 'zod';

const text=z.string().min(1).max(6000);
export const sourceReferenceSchema=z.object({module:z.string().regex(/^(packages|apps\/server)\/[A-Za-z0-9_./-]+\.tsx?$/),symbol:z.string().min(1).max(120)}).strict();
const jsonSchema=z.record(z.string(),z.unknown());
export const contractSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('EXISTING_ZOD'),reference:sourceReferenceSchema,schema:jsonSchema}).strict(),
  z.object({kind:z.literal('VALIDATED_PARENT'),reference:sourceReferenceSchema,validation:text,inheritedType:sourceReferenceSchema}).strict(),
  z.object({kind:z.literal('EXISTING_RETURN_TYPE'),reference:sourceReferenceSchema,projection:z.enum(['FUNCTION_RETURN','ROUTE_RESPONSE']),description:text}).strict(),
]);
export const workflowSchema=z.object({
  name:z.string().regex(/^[a-z_]+\.[a-z_]+$/),version:z.literal(1),family:text,
  implementation:z.enum(['PLAN_OPERATION','COMPOSED_STAGE','CONTROLLER_WORKFLOW']),
  availability:z.literal('IMPLEMENTED_CONTEXT_GATED'),directInvocation:z.literal(false),
  summary:text,input:contractSchema,output:contractSchema,
  executors:z.array(sourceReferenceSchema).min(1).max(8),
  entry:z.object({module:sourceReferenceSchema.shape.module,route:text.nullable(),jobTypes:z.array(text).max(8),parent:text}).strict(),
  trustedDependencies:z.array(text).min(1).max(12),constraints:z.array(text).min(1).max(15),
  cost:z.object({class:z.enum(['LOCAL','READ_ONLY_NETWORK','SUBSCRIPTION_NATIVE','METERED_VOICE']),detail:text}).strict(),
  cancellation:text,cache:text,failures:z.array(text).min(1).max(25),
  runtimeGate:z.object({evaluation:z.literal('AT_EXISTING_EXECUTION_BOUNDARY'),requirements:z.array(text).min(1).max(15),liveEvidence:z.literal('NOT_ASSERTED_BY_CATALOGUE')}).strict(),
}).strict();
export const catalogueSchema=z.object({schemaVersion:z.literal('1.0'),catalogueVersion:z.literal('1.0.0'),readOnly:z.literal(true),authority:z.literal('NO_EXECUTION_OR_APPROVAL_AUTHORITY'),nativePolicy:text,workflows:z.array(workflowSchema).min(1).max(150),unsupported:z.array(z.object({name:text,reason:text}).strict()).max(20)}).strict();
export type WorkflowDefinition=z.infer<typeof workflowSchema>;
export type WorkflowCatalogue=z.infer<typeof catalogueSchema>;
