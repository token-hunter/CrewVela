use super::*;

impl RoundtableManager {
    /// Resolves a lost send acknowledgement, including a first send whose
    /// thread ID never reached the client or a queue item already withdrawn.
    pub(crate) fn request_thread(&self, id: &str, directory: &str) -> Result<Option<Thread>> {
        validate_request_id(id)?;
        let directory = Self::directory_lookup_key(directory);
        let state = self.lock()?;
        let thread_id = state
            .connection
            .query_row(
                "SELECT r.thread_id FROM roundtable_requests r
             JOIN roundtable_threads t ON t.id = r.thread_id
             WHERE r.id = ?1 AND t.directory_key = ?2",
                params![id, directory],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        thread_id
            .map(|thread_id| {
                let stored = read_thread(&state.connection, &thread_id)?;
                stored.ensure_open()?;
                Ok(stored.data)
            })
            .transpose()
    }
}
