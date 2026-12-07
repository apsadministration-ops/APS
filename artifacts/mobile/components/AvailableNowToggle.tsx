import { View, Text, StyleSheet, Switch, ActivityIndicator } from "react-native";
import { Feather } from "@expo/vector-icons";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetMyAvailability, useSetMyAvailability, getGetMyAvailabilityQueryKey,
} from "@workspace/api-client-react";
import { useColors } from "@/hooks/useColors";
import { alertMessage } from "@/utils/confirm";
import { selection as hapticSelection } from "@/utils/haptics";

/**
 * Mechanic "Available now" switch. While on, customers whose location is
 * inside this mechanic's service radius see them under Active Mechanics and
 * can request them directly. The server turns it off automatically after 12h.
 * Hidden when the endpoint is unavailable (e.g. mechanic not yet approved).
 */
export function AvailableNowToggle() {
  const colors = useColors();
  const qc = useQueryClient();
  const { data, isLoading, error } = useGetMyAvailability({
    query: { queryKey: getGetMyAvailabilityQueryKey(), refetchInterval: 60_000, retry: false },
  });
  const setAvailability = useSetMyAvailability();

  if (error) return null;

  const on = data?.available ?? false;
  const expires = data?.expiresAt ? new Date(data.expiresAt) : null;

  const onToggle = (next: boolean) => {
    hapticSelection();
    setAvailability.mutate({ data: { available: next } }, {
      onSuccess: (res) => qc.setQueryData(getGetMyAvailabilityQueryKey(), res),
      onError: (e: any) => void alertMessage("Couldn't update", e?.message ?? "Try again."),
    });
  };

  return (
    <View style={[styles.card, { backgroundColor: on ? "#22C55E12" : colors.card, borderColor: on ? "#22C55E40" : colors.border }]}>
      <View style={[styles.icon, { backgroundColor: on ? "#22C55E" : colors.secondary }]}>
        <Feather name={on ? "zap" : "zap-off"} size={18} color={on ? "white" : colors.mutedForeground} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.title, { color: colors.foreground }]}>Available now</Text>
        <Text style={[styles.sub, { color: colors.mutedForeground }]}>
          {on && expires
            ? `Customers nearby can request you directly · auto-off ${expires.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
            : "Turn on to appear under Active Mechanics for nearby customers"}
        </Text>
      </View>
      {isLoading || setAvailability.isPending ? (
        <ActivityIndicator color={colors.primary} />
      ) : (
        <Switch
          value={on}
          onValueChange={onToggle}
          trackColor={{ false: colors.border, true: "#22C55E" }}
          accessibilityLabel="Available now"
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14, borderRadius: 14, borderWidth: 1, marginBottom: 16 },
  icon: { width: 38, height: 38, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 14, fontWeight: "700" },
  sub: { fontSize: 12, marginTop: 2 },
});
