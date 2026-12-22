-- Additive migration: retain existing status values and all message records.
IF COL_LENGTH(N'dbo.Messages', N'publishing_started_at') IS NULL
    ALTER TABLE dbo.Messages ADD publishing_started_at DATETIME2 NULL;
GO
IF COL_LENGTH(N'dbo.Messages', N'publication_review') IS NULL
    ALTER TABLE dbo.Messages ADD publication_review BIT NOT NULL
        CONSTRAINT DF_Messages_PublicationReview DEFAULT 0 WITH VALUES;
GO
IF COL_LENGTH(N'dbo.Messages', N'telegram_chat_id') IS NULL
    ALTER TABLE dbo.Messages ADD telegram_chat_id BIGINT NULL;
GO
IF COL_LENGTH(N'dbo.Messages', N'telegram_message_id') IS NULL
    ALTER TABLE dbo.Messages ADD telegram_message_id BIGINT NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE object_id = OBJECT_ID(N'dbo.Messages')
                 AND name = N'IX_Messages_Publication')
    CREATE INDEX IX_Messages_Publication
        ON dbo.Messages(status, publication_review, publishing_started_at);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE object_id = OBJECT_ID(N'dbo.Messages')
                 AND name = N'IX_Messages_UserHistory')
    CREATE INDEX IX_Messages_UserHistory ON dbo.Messages(user_id, id DESC);
GO
