import cf from '@openaddresses/cloudfriend';

export default {
    Description: 'Source database parameter group for a pglogical migration into the tak-infra Postgres cluster',
    Parameters: {
        GitSha: {
            Description: 'GitSha that is currently being deployed',
            Type: 'String'
        },
        Environment: {
            Description: 'VPC/ECS Stack to deploy into',
            Type: 'String',
            Default: 'prod'
        },
        SourceFamily: {
            Description: 'Parameter group family of the source database',
            Type: 'String',
            Default: 'postgres18'
        },
        MaxSlotWalKeepSize: {
            Description: 'MB of WAL a replication slot may retain on the source before it is invalidated - keep below the free storage of the source',
            Type: 'Number',
            MinValue: 1024
        }
    },
    Resources: {
        SourceDBParamGroup: {
            Type: 'AWS::RDS::DBParameterGroup',
            Properties: {
                Description: 'Parameter group for source DB',
                Family: cf.ref('SourceFamily'),
                Parameters: {
                    shared_preload_libraries: 'pg_stat_statements,pg_tle,pglogical',
                    'rds.logical_replication': '1',
                    wal_sender_timeout: '0',
                    max_slot_wal_keep_size: cf.ref('MaxSlotWalKeepSize')
                },
                Tags: [{
                    Key: 'Name',
                    Value: cf.join('-', [cf.stackName, 'source-param-group'])
                }]
            }
        },
    },
    Outputs: {
        SourceDBParamGroup: {
            Description: 'Name of the source DB parameter group',
            Value: cf.ref('SourceDBParamGroup')
        },
    }
};
