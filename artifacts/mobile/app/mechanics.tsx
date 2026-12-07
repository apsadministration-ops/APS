import { View, Text, StyleSheet, FlatList, Pressable, ActivityIndicator } from "react-native";
import { useColors } from "@/hooks/useColors";
import { Feather } from "@expo/vector-icons";
import { Stack, useRouter, useLocalSearchParams } from "expo-router";
import {
  useListMechanics, useAddFavorite, useRemoveFavorite,
  getListMechanicsQueryKey, MechanicSummary,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { selection as hapticSelection } from "@/utils/haptics";

/**
 * Customer mechanics list, opened from the two home tiles:
 *   scope=active    → mechanics active in the customer's area right now
 *   scope=favorites → the customer's saved mechanics (heart to unsave)
 * There is no browse-all list. "Request" is enabled only for mechanics who
 * are active right now; inactive favorites can still be viewed.
 */
export default function MechanicsScreen() {
  const colors = useColors();
  const router = useRouter();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ jobType?: string; scope?: string }>();
  const scope: "active" | "favorites" = params.scope === "active" ? "active" : "favorites";

  const queryParams = { scope, ...(params.jobType ? { jobType: params.jobType as any } : {}) };
  const { data: mechanics, isLoading, refetch, isRefetching } = useListMechanics(queryParams);
  // Prefix key refreshes both the Active and Favorite lists after a heart tap.
  const invalidateLists = () => qc.invalidateQueries({ queryKey: getListMechanicsQueryKey() });
  const addFav = useAddFavorite();
  const removeFav = useRemoveFavorite();

  const toggleFav = (m: MechanicSummary) => {
    hapticSelection();
    if (m.isFavorite) {
      removeFav.mutate({ mechanicId: m.id }, { onSuccess: invalidateLists });
    } else {
      addFav.mutate({ data: { mechanicId: m.id } }, { onSuccess: invalidateLists });
    }
  };

  const requestThisMechanic = (m: MechanicSummary) => {
    router.push({ pathname: "/request-service", params: { mechanicId: String(m.id), mechanicName: m.name } });
  };

  const renderItem = ({ item }: { item: MechanicSummary }) => {
    const tierColor = item.mechanicTier === "master" ? "#F472B6"
      : item.mechanicTier === "senior" ? "#FBBF24"
      : item.mechanicTier === "technician" ? "#34D399"
      : "#60A5FA";
    return (
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
        <Pressable style={styles.cardTop} onPress={() => router.push(`/mechanic/${item.id}`)}>
          <View style={[styles.avatar, { backgroundColor: tierColor + "30" }]}>
            <Text style={[styles.avatarText, { color: tierColor }]}>{item.name.charAt(0).toUpperCase()}</Text>
          </View>
          <View style={{ flex: 1 }}>
            <View style={styles.titleRow}>
              <Text style={[styles.name, { color: colors.foreground }]} numberOfLines={1}>{item.name}</Text>
              <Pressable onPress={() => toggleFav(item)} hitSlop={8}>
                <Feather
                  name="heart"
                  size={20}
                  color={item.isFavorite ? "#EF4444" : colors.mutedForeground}
                  style={item.isFavorite ? undefined : { opacity: 0.5 }}
                />
              </Pressable>
            </View>
            <View style={styles.metaRow}>
              <View style={[styles.statusPill, { backgroundColor: item.isActive ? "#22C55E20" : colors.secondary }]}>
                <View style={[styles.statusDot, { backgroundColor: item.isActive ? "#22C55E" : colors.mutedForeground }]} />
                <Text style={[styles.statusText, { color: item.isActive ? "#15803D" : colors.mutedForeground }]}>
                  {item.isActive ? "Active now" : "Not active"}
                </Text>
              </View>
              {item.mechanicTier ? (
                <View style={[styles.tierPill, { backgroundColor: tierColor + "20", borderColor: tierColor }]}>
                  <Text style={[styles.tierText, { color: tierColor }]}>{item.mechanicTier.toUpperCase()}</Text>
                </View>
              ) : null}
              {item.averageRating != null ? (
                <View style={styles.ratingRow}>
                  <Feather name="star" size={12} color={colors.primary} />
                  <Text style={[styles.ratingText, { color: colors.foreground }]}>
                    {item.averageRating.toFixed(1)} ({item.reviewCount})
                  </Text>
                </View>
              ) : (
                <Text style={[styles.muted, { color: colors.mutedForeground }]}>No reviews yet</Text>
              )}
              <Text style={[styles.muted, { color: colors.mutedForeground }]}>· {item.completedJobs} jobs</Text>
              {item.flagCount > 0 ? (
                <View style={styles.flagPill}>
                  <Feather name="flag" size={10} color="#EF4444" />
                  <Text style={styles.flagText}>{item.flagCount}</Text>
                </View>
              ) : null}
            </View>
            {item.city ? (
              <Text style={[styles.muted, { color: colors.mutedForeground, marginTop: 2 }]} numberOfLines={1}>
                <Feather name="map-pin" size={11} /> {item.city}{item.region ? `, ${item.region}` : ""}
              </Text>
            ) : null}
          </View>
        </Pressable>
        <View style={styles.actionRow}>
          <Pressable
            style={[styles.actionBtn, styles.secondaryBtn, { borderColor: colors.border, backgroundColor: colors.background }]}
            onPress={() => router.push(`/mechanic/${item.id}`)}
          >
            <Feather name="user" size={14} color={colors.foreground} />
            <Text style={[styles.secondaryBtnText, { color: colors.foreground }]}>View profile</Text>
          </Pressable>
          {item.isActive ? (
            <Pressable
              style={[styles.actionBtn, styles.primaryBtn, { backgroundColor: colors.primary }]}
              onPress={() => requestThisMechanic(item)}
            >
              <Feather name="send" size={14} color="white" />
              <Text style={styles.primaryBtnText}>Request</Text>
            </Pressable>
          ) : (
            <View style={[styles.actionBtn, styles.secondaryBtn, { borderColor: colors.border, backgroundColor: colors.card, opacity: 0.7 }]}>
              <Feather name="clock" size={14} color={colors.mutedForeground} />
              <Text style={[styles.secondaryBtnText, { color: colors.mutedForeground }]}>Not active now</Text>
            </View>
          )}
        </View>
      </View>
    );
  };

  return (
    <>
      <Stack.Screen options={{
        // Root stack hides headers by default; show it here so the customer
        // can tell the Active and Favorite lists apart and navigate back.
        headerShown: true,
        headerBackTitle: "Back",
        title: scope === "active" ? "Active Mechanics" : "Favorite Mechanics",
        headerStyle: { backgroundColor: colors.background },
        headerTintColor: colors.foreground,
      }} />
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        {isLoading ? (
          <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />
        ) : (
          <FlatList
            data={mechanics ?? []}
            keyExtractor={(m) => String(m.id)}
            renderItem={renderItem}
            contentContainerStyle={{ padding: 16, paddingBottom: 100 }}
            onRefresh={refetch}
            refreshing={isRefetching}
            ListHeaderComponent={
              <View style={[styles.heroCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Feather name={scope === "active" ? "zap" : "heart"} size={20} color={scope === "active" ? "#22C55E" : "#EF4444"} />
                <Text style={[styles.heroText, { color: colors.foreground }]}>
                  {scope === "active"
                    ? "Mechanics available right now who cover your area. Tap Request to send your job straight to them."
                    : "Your saved mechanics. When a favorite is active, you can request them directly."}
                </Text>
              </View>
            }
            ListEmptyComponent={
              <View style={[styles.empty, { backgroundColor: colors.card, borderColor: colors.border }]}>
                <Feather name={scope === "active" ? "zap-off" : "heart"} size={40} color={colors.mutedForeground} />
                <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
                  {scope === "active" ? "No active mechanics nearby" : "No favorites yet"}
                </Text>
                <Text style={[styles.emptyDesc, { color: colors.mutedForeground }]}>
                  {scope === "active"
                    ? "No mechanics covering your area are available right now. Check back soon, or use Request a Service and we'll match you."
                    : "Tap the heart on a mechanic's card or profile to save them here."}
                </Text>
              </View>
            }
          />
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  heroCard: {
    flexDirection: "row", alignItems: "center", gap: 10,
    padding: 12, borderRadius: 12, borderWidth: 1, marginBottom: 12,
  },
  heroText: { flex: 1, fontSize: 13, lineHeight: 18 },
  card: { padding: 14, borderWidth: 1, borderRadius: 14, marginBottom: 10, gap: 12 },
  cardTop: { flexDirection: "row", gap: 12 },
  avatar: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  avatarText: { fontSize: 20, fontWeight: "700" },
  titleRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 8 },
  name: { fontSize: 16, fontWeight: "700", flex: 1 },
  metaRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 4 },
  tierPill: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, borderWidth: 1 },
  tierText: { fontSize: 10, fontWeight: "700", letterSpacing: 0.5 },
  ratingRow: { flexDirection: "row", alignItems: "center", gap: 3 },
  ratingText: { fontSize: 12, fontWeight: "600" },
  muted: { fontSize: 12 },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  statusText: { fontSize: 10, fontWeight: "700" },
  flagPill: { flexDirection: "row", alignItems: "center", gap: 3, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: "#EF444420" },
  flagText: { fontSize: 10, color: "#EF4444", fontWeight: "700" },
  actionRow: { flexDirection: "row", gap: 8 },
  actionBtn: {
    flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 6, height: 40, borderRadius: 10,
  },
  primaryBtn: {},
  primaryBtnText: { color: "white", fontWeight: "700", fontSize: 13 },
  secondaryBtn: { borderWidth: 1 },
  secondaryBtnText: { fontWeight: "700", fontSize: 13 },
  empty: { padding: 40, alignItems: "center", borderWidth: 1, borderRadius: 14, borderStyle: "dashed", gap: 8 },
  emptyTitle: { fontSize: 16, fontWeight: "700" },
  emptyDesc: { fontSize: 13, textAlign: "center" },
});
