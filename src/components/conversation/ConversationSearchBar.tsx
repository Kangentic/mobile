import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { TranscriptEntryWire } from '@kangentic/protocol';
import { Icon, IconButton, Text, TextField, useTheme } from '@/components';
import { findConversationMatches } from '@/conversation/conversationSearch';

/** The desktop's own wait before a typed query searches. */
const DEBOUNCE_MS = 120;
const GLYPH_SIZE = 16;

export interface ConversationSearchBarProps {
  /** The loaded window of the transcript: the only messages a search can reach. */
  entries: TranscriptEntryWire[];
  /**
   * Goes to the cell a match is in, or null when there is no match to be on
   * any more. Must be stable: a new one restarts the wait before a search.
   */
  onNavigate: (cellKey: string | null) => void;
}

/**
 * The chat's search bar (task #180 item 23, the desktop's
 * `ConversationSearchBar`): always there, over the messages the phone holds.
 * A typed query starts on no match; the keyboard's search key and the two
 * arrows step through them and wrap. The match is held by its cell's key, so
 * an older page loading above moves nothing.
 *
 * The desktop's list of results is left out: it would cover the chat.
 */
export function ConversationSearchBar({ entries, onNavigate }: ConversationSearchBarProps): React.JSX.Element {
  const theme = useTheme();
  const [query, setQuery] = useState('');
  const [searchedQuery, setSearchedQuery] = useState('');
  const [currentMatchKey, setCurrentMatchKey] = useState<string | null>(null);

  useEffect(() => {
    if (query === searchedQuery) return undefined;
    const timer = setTimeout(() => {
      setSearchedQuery(query);
      setCurrentMatchKey(null);
      onNavigate(null);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, searchedQuery, onNavigate]);

  const matchKeys = useMemo(() => findConversationMatches(entries, searchedQuery), [entries, searchedQuery]);
  const matchCount = matchKeys.length;
  const currentIndex = currentMatchKey === null ? -1 : matchKeys.indexOf(currentMatchKey);

  const step = (direction: 1 | -1): void => {
    // The search key can beat the wait, and it searches for what the field says now.
    const unsearched = query !== searchedQuery;
    const keys = unsearched ? findConversationMatches(entries, query) : matchKeys;
    const fromIndex = unsearched ? -1 : currentIndex;
    const firstIndex = direction === 1 ? 0 : keys.length - 1;
    const nextIndex = fromIndex < 0 ? firstIndex : (fromIndex + direction + keys.length) % keys.length;
    const nextKey = keys[nextIndex] ?? null;
    if (nextKey === null && !unsearched) return;
    setSearchedQuery(query);
    setCurrentMatchKey(nextKey);
    onNavigate(nextKey);
  };

  const searching = searchedQuery.trim().length > 0;

  return (
    <View style={{ paddingTop: theme.spacing.sm, paddingHorizontal: theme.spacing.md }}>
      <View
        style={[
          styles.field,
          {
            gap: theme.spacing.sm,
            paddingLeft: theme.spacing.md,
            // With the arrows up, their own 44 is the room at the edge.
            paddingRight: searching ? 0 : theme.spacing.md,
            minHeight: theme.minTouchSize,
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
            borderRadius: theme.radii.md,
          },
        ]}
      >
        <Icon name="search" size={GLYPH_SIZE} color="muted" />
        <TextField
          testID="conversation-search-input"
          accessibilityLabel="Search this conversation"
          placeholder="Search this conversation"
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={() => step(1)}
          // Keeps the keyboard up, so each press of its search key steps on.
          submitBehavior="submit"
          returnKeyType="search"
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.input}
        />
        {searching ? (
          <>
            <Text variant="caption" color="muted" numberOfLines={1} style={styles.count} testID="conversation-search-count">
              {matchCount === 0 ? 'No results' : `${currentIndex + 1} of ${matchCount}`}
            </Text>
            <View style={styles.arrows}>
              <IconButton
                iconName="chevron-up"
                variant="plain"
                accessibilityLabel="Previous match"
                disabled={matchCount === 0}
                onPress={() => step(-1)}
                testID="conversation-search-previous"
              />
              <IconButton
                iconName="chevron-down"
                variant="plain"
                accessibilityLabel="Next match"
                disabled={matchCount === 0}
                onPress={() => step(1)}
                testID="conversation-search-next"
              />
            </View>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    // The box draws the border, the fill and the padding; the field is bare inside it.
    flex: 1,
    minWidth: 0,
    borderWidth: 0,
    paddingHorizontal: 0,
    backgroundColor: 'transparent',
  },
  count: {
    flexShrink: 0,
    fontVariant: ['tabular-nums'],
  },
  arrows: {
    flexDirection: 'row',
  },
});
