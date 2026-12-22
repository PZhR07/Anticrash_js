-- Run in the target SQL Server database. Existing tables are preserved.
IF OBJECT_ID(N'dbo.Users', N'U') IS NULL
CREATE TABLE dbo.Users (
    user_id BIGINT NOT NULL PRIMARY KEY,
    username NVARCHAR(64) NULL,
    first_name NVARCHAR(256) NULL,
    nickname NVARCHAR(64) NULL,
    joined_at DATETIME2 NOT NULL DEFAULT GETDATE(),
    last_message_at DATETIME2 NULL
);
GO
IF OBJECT_ID(N'dbo.Messages', N'U') IS NULL
CREATE TABLE dbo.Messages (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    message_uuid VARCHAR(36) NOT NULL UNIQUE,
    user_id BIGINT NOT NULL,
    nickname NVARCHAR(64) NULL,
    [text] NVARCHAR(MAX) NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'pending',
    created_at DATETIME2 NOT NULL DEFAULT GETDATE(),
    admin_reply NVARCHAR(MAX) NULL,
    CONSTRAINT CK_Messages_Status CHECK
        (status IN ('pending', 'publishing', 'approved', 'rejected'))
);
GO
IF OBJECT_ID(N'dbo.Settings', N'U') IS NULL
CREATE TABLE dbo.Settings (
    [key] NVARCHAR(100) NOT NULL PRIMARY KEY,
    value NVARCHAR(MAX) NULL
);
GO
IF OBJECT_ID(N'dbo.BannedUsers', N'U') IS NULL
CREATE TABLE dbo.BannedUsers (user_id BIGINT NOT NULL PRIMARY KEY);
GO
IF OBJECT_ID(N'dbo.OnlineAdmins', N'U') IS NULL
CREATE TABLE dbo.OnlineAdmins (
    user_id BIGINT NOT NULL PRIMARY KEY,
    username NVARCHAR(64) NULL,
    first_name NVARCHAR(256) NULL,
    login_time DATETIME2 NOT NULL DEFAULT GETDATE(),
    last_seen_at DATETIME2 NOT NULL DEFAULT GETDATE()
);
GO
IF OBJECT_ID(N'dbo.AdminAuditLogs', N'U') IS NULL
CREATE TABLE dbo.AdminAuditLogs (
    id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
    admin_user_id BIGINT NOT NULL,
    action NVARCHAR(64) NOT NULL,
    target_user_id BIGINT NULL,
    message_uuid VARCHAR(36) NULL,
    details NVARCHAR(MAX) NULL,
    created_at DATETIME2 NOT NULL DEFAULT GETDATE()
);
GO
