import { useCallback, useEffect, useRef, useState } from 'react';
import type { WsServerMessage } from '../../shared/types.ts';
import { DashboardWsClient, type WsConnectionState } from '../lib/ws-client.ts';

export function useDashboardWs({
  enabled,
  activeNodeId = 'local',
  activeServer,
  onMessage,
  onReconnectOpen,
}: {
  enabled: boolean;
  activeNodeId?: string;
  activeServer: string | null;
  onMessage: (msg: WsServerMessage) => void;
  onReconnectOpen?: () => void;
}) {
  const [wsState, setWsState] = useState<WsConnectionState>('closed');
  const clientRef = useRef<DashboardWsClient | null>(null);
  const onMessageRef = useRef(onMessage);
  const onReconnectRef = useRef(onReconnectOpen);
  const prevStateRef = useRef<WsConnectionState>('closed');

  onMessageRef.current = onMessage;
  onReconnectRef.current = onReconnectOpen;

  useEffect(() => {
    if (!enabled) {
      clientRef.current?.disconnect(true);
      clientRef.current = null;
      setWsState('closed');
      return;
    }

    const client = new DashboardWsClient({
      onStateChange: (next) => {
        const prev = prevStateRef.current;
        prevStateRef.current = next;
        setWsState(next);
        if (next === 'open' && prev !== 'open') {
          onReconnectRef.current?.();
        }
      },
      onMessage: (msg) => {
        onMessageRef.current(msg);
      },
    });

    clientRef.current = client;
    client.setActiveNode(activeNodeId, false);
    client.setActiveServer(activeServer);
    client.connect();

    return () => {
      client.disconnect(true);
      if (clientRef.current === client) {
        clientRef.current = null;
      }
    };
  }, [enabled]);

  useEffect(() => {
    clientRef.current?.setActiveNode(activeNodeId, true);
  }, [activeNodeId]);

  useEffect(() => {
    clientRef.current?.setActiveServer(activeServer);
  }, [activeServer]);

  const reconnectNow = useCallback(() => {
    clientRef.current?.reconnectNow();
  }, []);

  return { wsState, reconnectNow };
}
