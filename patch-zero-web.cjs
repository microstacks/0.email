'use strict';

const fs = require('node:fs');

function patch(file, edits) {
  let source = fs.readFileSync(file, 'utf8');
  for (const [before, after, expected = 1] of edits) {
    const count = typeof before === 'string' ? source.split(before).length - 1 : [...source.matchAll(before)].length;
    if (count !== expected) throw new Error(`Review Zero chat patch for ${file}: ${before}`);
    source = source.replaceAll(before, after);
  }
  fs.writeFileSync(file, source);
}

// Optional hosted billing must not invalidate the user's local session.
const billingHook = 'apps/mail/hooks/use-billing.ts';
const billing = fs.readFileSync(billingHook, 'utf8');
const billingSignOut = "  useEffect(() => {\n    if (error) signOut();\n  }, [error]);\n\n";
if (billing.split(billingSignOut).length !== 2) throw new Error('Zero billing logout handler changed');
fs.writeFileSync(billingHook, billing
  .replace(billingSignOut, '')
  .replace("import { signOut } from '@/lib/auth-client';\n", '')
  .replace("import { useEffect, useMemo } from 'react';", "import { useMemo } from 'react';")
  .replace('const { customer, refetch, isLoading, error } = useCustomer();',
    'const { customer, refetch, isLoading } = useCustomer();'));

patch('apps/mail/components/create/ai-chat.tsx', [
  ["import { useBilling } from '@/hooks/use-billing';\n", ''],
  ["import { VoiceProvider } from '@/providers/voice-provider';\n", ''],
  ["import { VoiceButton } from '../voice-button';\n", ''],
  ['                <VoiceProvider>\n                  <VoiceButton />\n                </VoiceProvider>\n', ''],
  ["import { useRef, useCallback, useEffect } from 'react';", "import { useRef, useCallback, useEffect, useId } from 'react';"],
  ['export interface AIChatProps {', `export type ChatModelState = 'checking' | 'ready' | 'setup' | 'session' | 'unavailable';

export interface AIChatProps {
  modelState: ChatModelState;
  retryModels: () => void;`],
  ['  messages,\n  setInput,\n  error,', '  messages,\n  input,\n  setInput,\n  modelState,\n  retryModels,\n  error,'],
  ['  const { chatMessages } = useBilling();', "  const canSend = modelState === 'ready' && status !== 'submitted' && status !== 'streaming';"],
  ['  const messagesEndRef = useRef<HTMLDivElement>(null);', '  const formId = useId();\n  const messagesEndRef = useRef<HTMLDivElement>(null);'],
  ["  const [, setPricingDialog] = useQueryState('pricingDialog');\n", ''],
  ['    e.preventDefault();\n    handleSubmit(e);', '    e.preventDefault();\n    if (!canSend || !input.trim()) return;\n    handleSubmit(e);'],
  ["    if (aiSidebarOpen === 'true') {", "    if (aiSidebarOpen === 'true' && modelState === 'ready') {"],
  ['  }, [aiSidebarOpen, editor]);', `  }, [aiSidebarOpen, editor, modelState]);

  useEffect(() => {
    editor?.setEditable(modelState === 'ready');
  }, [editor, modelState]);`],
  [/\{chatMessages && !chatMessages\.enabled \? \([\s\S]+?\) : !messages\.length \? \(/g, `{modelState !== 'ready' && !messages.length ? (
            <div className="flex min-h-32 flex-col items-center justify-center gap-3 text-center">
              <p role="status" className="text-sm text-muted-foreground">
                {modelState === 'checking' ? 'Checking Models...' :
                  modelState === 'setup' ? 'No default model is selected.' :
                  modelState === 'session' ? 'Models sign-in required.' : 'Models is temporarily unavailable.'}
              </p>
              {modelState === 'setup' && <Button asChild size="sm"><a href="/models/connect">Open Models</a></Button>}
              {modelState === 'session' && <Button asChild size="sm"><a href="/login">Sign in</a></Button>}
              {modelState === 'unavailable' && <Button size="sm" onClick={retryModels}>Retry</Button>}
            </div>
          ) : !messages.length ? (`],
  ['                  disabled={!chatMessages.enabled}', '                  aria-label="Send message"\n                  disabled={!canSend || !input.trim()}'],
  ['id="ai-chat-form" onSubmit={onSubmit}', 'id={formId} onSubmit={onSubmit}'],
  ['form="ai-chat-form"', 'form={formId}'],
]);

patch('apps/mail/components/ui/ai-sidebar.tsx', [
  ["import { AIChat }", "import { AIChat, type ChatModelState }"],
  ["import { Button } from '@/components/ui/button';", "import { Button } from '@/components/ui/button';\nimport { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';"],
  ["import { useQueryClient } from '@tanstack/react-query';", "import { useQuery } from '@tanstack/react-query';"],
  ["import { useBilling } from '@/hooks/use-billing';\n", ''],
  ["import { useTRPC } from '@/providers/query-provider';\n", ''],
  ["import { Tools } from '../../../server/src/types';\n", ''],
  ["import { useLabels } from '@/hooks/use-labels';\n", ''],
  ["import posthog from 'posthog-js';\n", ''],
  ["import { X, Expand, Plus } from 'lucide-react';", "import { X, Expand, Plus, Settings2, ChevronDown } from 'lucide-react';"],
  ["import { Gauge } from '@/components/ui/gauge';\n", ''],
  ['  isPro: boolean;\n', ''],
  ['  isPro,\n', ''],
  ['interface ChatHeaderProps {', `type ChatModel = { id: string; name: string };
type ChatCatalog = { status: ChatModelState; models: ChatModel[] };

interface ChatHeaderProps {
  models: ChatModel[];
  model: string;
  modelLocked: boolean;
  onModelChange: (id: string) => void;`],
  ['function ChatHeader({\n', 'function ChatHeader({\n  models,\n  model,\n  modelLocked,\n  onModelChange,\n'],
  ['      <div className="flex items-center gap-2">\n        {isFullScreen ? (', `      {models.length > 0 && (
        <Select value={model} onValueChange={onModelChange} disabled={modelLocked}>
          <SelectTrigger aria-label="Chat model" className="mx-1 h-8 min-w-0 max-w-40 flex-1 gap-1 px-2 text-xs [&>span]:block [&>span]:truncate">
            <SelectValue />
            <ChevronDown className="size-3 shrink-0" />
          </SelectTrigger>
          <SelectContent className="max-w-72">
            {models.map(choice => (
              <SelectItem key={choice.id} value={choice.id} className="break-words">{choice.name}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <div className="flex shrink-0 items-center gap-1">
        {isFullScreen ? (`],
  ["  const [, setPricingDialog] = useQueryState('pricingDialog');\n  const { chatMessages } = useBilling();\n", ''],
  [/        \{!isPro && \([\s\S]+?\n        \)\}/g, `        <TooltipProvider delayDuration={0}>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild variant="ghost" className="md:h-fit md:px-2">
                <a href="/models/connect" aria-label="Models"><Settings2 size={16} /></a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Models</TooltipContent>
          </Tooltip>
        </TooltipProvider>`],
  ['  const { isPro, track, refetch: refetchBilling } = useBilling();\n  const queryClient = useQueryClient();\n  const trpc = useTRPC();\n', ''],
  ['  const { refetch: refetchLabels } = useLabels();\n', ''],
  ['  const { data: activeConnection } = useActiveConnection();', `  const { data: activeConnection } = useActiveConnection();
  const modelQuery = useQuery({
    queryKey: ['zero-models-status'],
    enabled: !!open,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }): Promise<ChatCatalog> => {
      const res = await fetch('/api/stack/models/status', { cache: 'no-store', signal });
      if (!res.ok) throw new Error('Models status unavailable');
      const { status, models } = await res.json();
      return {
        status: ['ready', 'setup', 'session', 'unavailable'].includes(status) ? status : 'unavailable',
        models: status === 'ready' && Array.isArray(models) ? models : [],
      };
    },
  });
  const modelState = modelQuery.isError ? 'unavailable' : modelQuery.data?.status ?? 'checking';
  const models = modelQuery.data?.models ?? [];
  const [pickedModel, setPickedModel] = useState('models/default');
  const model = models.some(choice => choice.id === pickedModel) ? pickedModel : 'models/default';
  const retryModels = () => void modelQuery.refetch();`],
  ['    body: {\n      threadId:', '    body: {\n      model,\n      threadId:'],
  ['    chatState.setMessages([]);\n', "    chatState.setMessages([]);\n    setPickedModel('models/default');\n"],
  [/    onError\(error\) \{[\s\S]+?      await refetchBilling\(\);\n    \},/g, `    onError() {
      void modelQuery.refetch();
      toast.error('Could not get a reply from the selected model.');
    },`],
  [/^\s+isPro=\{isPro \?\? false\}\n/gm, '', 2],
  ['onNewChat={handleNewChat}', `onNewChat={handleNewChat}
                      models={models}
                      model={model}
                      modelLocked={chatState.status === 'streaming' || chatState.status === 'submitted'}
                      onModelChange={setPickedModel}`, 2],
  ['<AIChat {...chatState} />', '<AIChat {...chatState} modelState={modelState} retryModels={retryModels} />', 2],
  [' lg:opacity-40 lg:hover:opacity-100', ''],
]);

for (const file of ['apps/mail/components/navigation.tsx', 'apps/mail/components/home/HomeContent.tsx']) {
  const source = fs.readFileSync(file, 'utf8');
  const onClick = /toast\.promise\(\s*signIn\.social\(\{\s*provider: 'google',[\s\S]*?error: 'Login redirect failed',\s*\},\s*\);/g;
  if ([...source.matchAll(onClick)].length !== 1) {
    throw new Error(`Zero Get Started handler changed in ${file}`);
  }
  fs.writeFileSync(file, source.replace(onClick, "navigate('/login');")
    .replace("import { signIn, useSession } from '@/lib/auth-client';", "import { useSession } from '@/lib/auth-client';")
    .replace("import { toast } from 'sonner';\n", ''));
}

fs.writeFileSync('apps/mail/app/(auth)/login/page.tsx', `import { Button } from '@/components/ui/button';

export default function LoginPage() {
  return (
    <main className="fixed inset-0 grid min-h-dvh place-items-center overflow-y-auto bg-[#101010] p-6 text-center text-white">
      <div className="w-full max-w-sm space-y-5">
        <h1 className="text-4xl font-bold">Login to Zero</h1>
        <p className="text-sm text-neutral-300">Sign in with your StackHub account.</p>
        <Button asChild className="w-full">
          <a href="/api/stack/login">Sign in with StackHub</a>
        </Button>
      </div>
    </main>
  );
}`);

fs.writeFileSync('apps/mail/components/connection/add.tsx', `import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from '../ui/dialog';
import { Button } from '../ui/button';
import { UserPlus } from 'lucide-react';
import type { ReactNode } from 'react';

export function AddConnectionDialog({ children, className, onOpenChange }: {
  children?: ReactNode; className?: string; onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Dialog onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        {children || <Button variant="dropdownItem" size="dropdownItem" className={className}><UserPlus size={16} /> Add email</Button>}
      </DialogTrigger>
      <DialogContent showOverlay>
        <DialogHeader>
          <DialogTitle>Connect Gmail</DialogTitle>
          <DialogDescription>Choose the Gmail mailbox to use in Zero.</DialogDescription>
        </DialogHeader>
        <form method="post" action="/api/stack/gmail/start">
          <Button type="submit">Connect Gmail</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}`);

const connectionsPage = 'apps/mail/app/(routes)/settings/connections/page.tsx';
const connections = fs.readFileSync(connectionsPage, 'utf8');
if (!connections.includes('await authClient.linkSocial(')) throw new Error('Zero reconnect action changed');
fs.writeFileSync(connectionsPage, connections
  .replace("import { useSession, authClient }", "import { useSession }")
  .replace(/await authClient\.linkSocial\(\{[\s\S]*?\}\);/, "window.location.assign('/api/stack/mailbox?manage=1');"));
